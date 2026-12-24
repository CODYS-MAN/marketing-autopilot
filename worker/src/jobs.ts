import { backoffDelayMs, type Job, type JobProgress, type JobType } from "@ma/core";
import type { Db } from "./db";
import { log } from "./log";

export type HandlerResult = void | { type: "done" } | { type: "retry"; reason: string; delayMs?: number } | { type: "reschedule"; runAt: Date };

export type Handler = (job: Job, ctx: { attempt: number; maxAttempts: number }) => Promise<HandlerResult>;

export interface LoopOptions {
  workerId: string;
  pollMs: number;
  handlers: Partial<Record<JobType, Handler>>;
  /** Called when a job fails for good. */
  onGiveUp?: (job: Job, message: string) => Promise<void>;
  isPermanent?: (e: unknown) => boolean;
  signal?: AbortSignal;
}

export async function claimJob(db: Db, workerId: string): Promise<Job | null> {
  const { data, error } = await db.rpc("claim_job", { p_worker: workerId });
  if (error) throw new Error(`claim_job: ${error.message}`);
  const rows = (data ?? []) as Job[];
  return rows[0] ?? null;
}

async function finish(db: Db, job: Job, patch: Record<string, unknown>) {
  const { error } = await db.from("jobs").update({ locked_at: null, locked_by: null, ...patch }).eq("id", job.id);
  if (error) log.error("failed to update job", { job: job.id, error: error.message });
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
  try {
    const r = (await handler(job, ctx)) ?? { type: "done" as const };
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

/** Poll the jobs table forever (until aborted). One job at a time per process; run more processes to scale. */
export async function runLoop(db: Db, opts: LoopOptions): Promise<void> {
  log.info("worker started", { worker: opts.workerId, types: Object.keys(opts.handlers) });
  while (!opts.signal?.aborted) {
    let job: Job | null = null;
    try {
      job = await claimJob(db, opts.workerId);
    } catch (e) {
      log.error("claim failed", { error: (e as Error).message });
    }
    if (job) {
      await runOne(db, job, opts);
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
