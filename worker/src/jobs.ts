import { backoffDelayMs, type Job, type JobProgress, type JobType } from "@ma/core";
import type { Db } from "./db";
import { log } from "./log";

export type HandlerResult = void | { type: "done" } | { type: "retry"; reason: string; delayMs?: number } | { type: "reschedule"; runAt: Date };

export type Handler = (job: Job, ctx: { attempt: number; maxAttempts: number }) => Promise<HandlerResult>;

/**
 * Jobs that take many minutes, or need the slide browser or ffmpeg. They run one at a time in the slow
 * lane, so a person's own upload, an approval or a post that is due never waits behind them.
 */
export const SLOW_JOBS: readonly JobType[] = ["build_template", "generate_playbook_posts", "make_reel", "blog_find_topics", "blog_write_article", "ads_find_competitors", "ads_look_up_competitor", "research_pain_points", "ads_plan_analysis", "ads_plan_ideas", "ads_suggest_audiences", "ads_find_top_ads"];

/** A running job renews its lock this often… */
const HEARTBEAT_MS = 60_000;
/** …and one that hasn't for this long was cut off (crash, deploy) and is started again. */
const STALE_AFTER = "5 minutes";

export interface LoopOptions {
  workerId: string;
  /** Only take these jobs (default: every type with a handler). */
  types?: JobType[];
  heartbeatMs?: number;
  pollMs: number;
  handlers: Partial<Record<JobType, Handler>>;
  /** Called when a job fails for good. */
  onGiveUp?: (job: Job, message: string) => Promise<void>;
  isPermanent?: (e: unknown) => boolean;
  signal?: AbortSignal;
}

export async function claimJob(db: Db, workerId: string, types: JobType[]): Promise<Job | null> {
  const { data, error } = await db.rpc("claim_job", { p_worker: workerId, p_types: types, p_stale_after: STALE_AFTER });
  if (error) throw new Error(`claim_job: ${error.message}`);
  const rows = (data ?? []) as Job[];
  return rows[0] ?? null;
}

async function finish(db: Db, job: Job, patch: Record<string, unknown>) {
  // Only while the job is still ours: another lane may have taken it over if our lock ran out.
  const { error } = await db
    .from("jobs")
    .update({ locked_at: null, locked_by: null, ...patch })
    .eq("id", job.id)
    .eq("locked_by", job.locked_by ?? "");
  if (error) log.error("failed to update job", { job: job.id, error: error.message });
}

/** Keeps the job's lock fresh until the returned function is called. */
function keepLocked(db: Db, job: Job, everyMs: number): () => void {
  const timer = setInterval(async () => {
    try {
      const { error } = await db.from("jobs").update({ locked_at: new Date().toISOString() }).eq("id", job.id).eq("locked_by", job.locked_by ?? "");
      if (error) log.warn("failed to renew job lock", { job: job.id, error: error.message });
    } catch (e) {
      log.warn("failed to renew job lock", { job: job.id, error: (e as Error).message });
    }
  }, everyMs);
  return () => clearInterval(timer);
}

/** Tells the dashboard which step a long job is on. */
export type ReportProgress<Step extends string = string> = (step: Step, count?: { done: number; of: number }) => Promise<void>;

/** Never fails the job: without the report the progress bar is only less exact. */
export function progressReporter(db: Db, job: Job): ReportProgress {
  return async (step, count) => {
    const progress: JobProgress = { step, at: new Date().toISOString(), ...count };
    try {
      const { error } = await db.from("jobs").update({ progress }).eq("id", job.id);
      if (error) log.warn("failed to report progress", { job: job.id, error: error.message });
    } catch (e) {
      log.warn("failed to report progress", { job: job.id, error: (e as Error).message });
    }
  };
}

export async function runOne(db: Db, job: Job, opts: LoopOptions): Promise<void> {
  const handler = opts.handlers[job.type];
  const ctx = { attempt: job.attempts, maxAttempts: job.max_attempts };
  if (!handler) {
    await finish(db, job, { status: "failed", last_error: `No handler for job type ${job.type}` });
    return;
  }
  const started = Date.now();
  const release = keepLocked(db, job, opts.heartbeatMs ?? HEARTBEAT_MS);
  try {
    const r = (await Promise.resolve()
      .then(() => handler(job, ctx))
      .finally(release)) ?? { type: "done" as const };
    if (r.type === "done") {
      await finish(db, job, { status: "done", last_error: null });
      log.info("job done", { job: job.id, type: job.type, ms: Date.now() - started });
    } else if (r.type === "reschedule") {
      // Not an attempt: give the attempt back.
      await finish(db, job, { status: "queued", run_at: r.runAt.toISOString(), attempts: Math.max(0, job.attempts - 1) });
    } else {
      const delay = r.delayMs ?? backoffDelayMs(job.attempts);
      await finish(db, job, { status: "queued", run_at: new Date(Date.now() + delay).toISOString(), last_error: r.reason });
      log.warn("job will retry", { job: job.id, type: job.type, attempt: job.attempts, delayMs: delay, reason: r.reason });
    }
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    const permanent = opts.isPermanent?.(e) ?? false;
    if (permanent || job.attempts >= job.max_attempts) {
      await finish(db, job, { status: "failed", last_error: message });
      log.error("job failed", { job: job.id, type: job.type, attempt: job.attempts, error: message });
      await opts.onGiveUp?.(job, message);
    } else {
      const delay = backoffDelayMs(job.attempts);
      await finish(db, job, { status: "queued", run_at: new Date(Date.now() + delay).toISOString(), last_error: message });
      log.warn("job errored; will retry", { job: job.id, type: job.type, attempt: job.attempts, delayMs: delay, error: message });
    }
  }
}

/**
 * One slow lane, and `fast` lanes for everything else. All share this process, whose locks (locks.ts)
 * keep them apart, so run a single worker. It also caps how many jobs talk to Claude at once.
 */
export async function runLanes(db: Db, opts: LoopOptions & { fast: number }): Promise<void> {
  const types = Object.keys(opts.handlers) as JobType[];
  const quick = types.filter((t) => !SLOW_JOBS.includes(t));
  await Promise.all([
    runLoop(db, { ...opts, workerId: `${opts.workerId}:slow`, types: types.filter((t) => SLOW_JOBS.includes(t)) }),
    ...Array.from({ length: opts.fast }, (_, i) => runLoop(db, { ...opts, workerId: `${opts.workerId}:fast-${i + 1}`, types: quick })),
  ]);
}

/** Poll the jobs table forever (until aborted), one job at a time. */
export async function runLoop(db: Db, opts: LoopOptions): Promise<void> {
  const types = opts.types ?? (Object.keys(opts.handlers) as JobType[]);
  log.info("worker started", { worker: opts.workerId, types });
  while (!opts.signal?.aborted) {
    let job: Job | null = null;
    try {
      job = await claimJob(db, opts.workerId, types);
    } catch (e) {
      log.error("claim failed", { error: (e as Error).message });
    }
    if (job) {
      try {
        await runOne(db, job, opts);
      } catch (e) {
        // One job must not take the others down with it.
        log.error("job crashed", { job: job.id, type: job.type, error: (e as Error).message });
      }
      continue; // drain the queue before sleeping
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, opts.pollMs);
      opts.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  log.info("worker stopped", { worker: opts.workerId });
}
