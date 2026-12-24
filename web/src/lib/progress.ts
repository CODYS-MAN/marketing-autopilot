import { type Job, type JobProgress, type Playbook, type ProgressTrack, type RunCandidate, runTrack, templateTrack } from "@ma/core";
import type { createClient } from "./supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

const JOB_COLUMNS = "status, locked_at, last_error, progress, payload, created_at, updated_at";
type JobRow = Pick<Job, "status" | "locked_at" | "last_error" | "created_at"> & {
  progress: JobProgress | null;
  payload: { run_key?: string; pain_point_id?: string };
  updated_at: string;
};

const isLive = (j: Pick<Job, "status">) => j.status === "queued" || j.status === "running";

/** The template being built, or null when none is. */
export async function loadTemplateProgress(supabase: Supabase, p: Playbook): Promise<ProgressTrack | null> {
  if (p.template_status !== "building") return null;
  const { data } = await supabase
    .from("jobs")
    .select(JOB_COLUMNS)
    .eq("type", "build_template")
    .eq("payload->>playbook_id", p.id)
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
    .limit(1)
    .returns<JobRow[]>();
  return templateTrack(data?.[0] ?? null, Date.now());
}

/** Sets started together are queued within moments of each other. */
const SAME_RUN_MS = 60_000;

interface RunContext {
  /** The run (candidate_group) of every candidate that isn't finished. */
  generating: (string | null)[];
  /** The languages the playbook posts in. */
  locales: string[];
  /** How many pain points a run covers. */
  painPoints: number;
}

/** The candidates being written right now, or null when none are. */
export async function loadRunProgress(supabase: Supabase, p: Playbook, { generating, locales, painPoints }: RunContext): Promise<ProgressTrack | null> {
  const { data } = await supabase
    .from("jobs")
    .select(JOB_COLUMNS)
    .eq("type", "generate_playbook_posts")
    .eq("payload->>playbook_id", p.id)
    .order("created_at", { ascending: false })
    .limit(60)
    .returns<JobRow[]>();
  const jobs = data ?? [];
  const active = jobs.filter((j) => isLive(j) || generating.includes(j.payload.run_key ?? ""));
  const input = { candidatesPerSet: p.candidates_per_run, locales };
  if (active.length === 0) {
    return generating.length ? { ...runTrack({ ...input, sets: [], candidates: [] }, 0), label: "Writing candidates", waiting: true } : null;
  }
  const since = Math.min(...active.map((j) => Date.parse(j.created_at))) - SAME_RUN_MS;
  const recent = jobs.filter((j) => Date.parse(j.created_at) >= since);
  // With topics from audiences, the job without a pain point only starts one job per pain point.
  const perPainPoint = p.topic_source === "audiences";
  const starting = perPainPoint ? recent.find((j) => !j.payload.pain_point_id && isLive(j)) : undefined;
  const writers = recent.filter((j) => !perPainPoint || j.payload.pain_point_id);
  // No writers: the playbook switched to audiences while a run from its brief was still going.
  const sets = starting ? Array<JobRow>(Math.max(1, painPoints)).fill(starting) : writers.length ? writers : active;
  const { data: candidates } = await supabase
    .from("briefs")
    .select("status, updated_at")
    .in("candidate_group", sets.map((j) => j.payload.run_key ?? "").filter(Boolean))
    .returns<RunCandidate[]>();
  return runTrack({ ...input, sets, candidates: candidates ?? [] }, Date.now());
}
