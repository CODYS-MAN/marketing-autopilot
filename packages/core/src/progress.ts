import { isMasterLocale } from "./locales";
import type { Job } from "./types";

/** What the worker last said about a running job: the step it is on, and how much of that step is done. */
export interface JobProgress {
  step: string;
  /** When it got there (ISO time). */
  at: string;
  done?: number;
  of?: number;
}

/** A progress bar at one moment, measured in the seconds each part usually takes. */
export interface ProgressTrack {
  label: string;
  /** Usual seconds of the work already done. */
  before: number;
  /** Usual seconds of the part being worked on. */
  step: number;
  /** Usual seconds of the work still to come. */
  after: number;
  /** Seconds spent on the current part so far. */
  elapsed: number;
  /** Not being worked on right now, so the bar stands still. */
  waiting: boolean;
}

/** Below this, a part that overruns isn't worth mentioning. */
const SLOW_SECONDS = 180;

/**
 * Where the bar stands. Claude doesn't report how far along it is, so within a part this is an estimate
 * from the usual time: it slows down near the end of the part and only passes it once the worker does.
 */
export function progressAt(t: ProgressTrack, elapsed = t.elapsed): { percent: number; secondsLeft: number; slow: boolean } {
  const e = t.waiting ? 0 : Math.max(0, elapsed);
  const share = e <= t.step ? (0.9 * e) / t.step : 0.9 + 0.09 * (1 - Math.exp(-(e - t.step) / t.step));
  return {
    percent: Math.min(99, (100 * (t.before + t.step * share)) / (t.before + t.step + t.after)),
    secondsLeft: Math.max(t.step - e, t.step * 0.1) + t.after,
    slow: !t.waiting && e > Math.max(2 * t.step, SLOW_SECONDS),
  };
}

export type ProgressJob = Pick<Job, "status" | "locked_at" | "last_error" | "progress">;

function secondsSince(iso: string | null | undefined, now: number): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : Math.max(0, (now - t) / 1000);
}

/** Why a queued job isn't running yet. */
function queuedLabel(job: Pick<Job, "last_error"> | null): string {
  return job?.last_error ? "The last try didn't work, so it runs again soon" : "In line: starts as soon as the worker is free";
}

// ---------------------------------------------------------------------------
// Building a template
// ---------------------------------------------------------------------------

export const TEMPLATE_STEPS = [
  { step: "design", label: "Designing the slides", seconds: 330 },
  { step: "sample", label: "Drawing a sample carousel", seconds: 40 },
  { step: "improve", label: "Checking the sample and improving it", seconds: 240 },
  { step: "finish", label: "Drawing the final sample", seconds: 60 },
] as const;
export type TemplateStep = (typeof TEMPLATE_STEPS)[number]["step"];

const sum = (list: readonly { seconds: number }[]) => list.reduce((n, s) => n + s.seconds, 0);

/** `job` is null when it can't be seen, e.g. a teammate started it. */
export function templateTrack(job: ProgressJob | null, now: number): ProgressTrack {
  const running = job?.status === "running";
  const i = running ? Math.max(0, TEMPLATE_STEPS.findIndex((s) => s.step === job.progress?.step)) : 0;
  const current = TEMPLATE_STEPS[i]!;
  return {
    label: running ? `Step ${i + 1} of ${TEMPLATE_STEPS.length}: ${current.label}` : job ? queuedLabel(job) : "Building the template",
    before: sum(TEMPLATE_STEPS.slice(0, i)),
    step: current.seconds,
    after: sum(TEMPLATE_STEPS.slice(i + 1)),
    elapsed: running ? secondsSince(job.progress?.at ?? job.locked_at, now) : 0,
    waiting: !running,
  };
}

// ---------------------------------------------------------------------------
// Writing candidates: one set per pain point (or a single set from the brief), then all their captions
// ---------------------------------------------------------------------------

export type RunStep = "write" | "slides";

const WRITE_SECONDS = 100;
const DRAW_SECONDS = 10;
const TRANSLATE_SECONDS = 40;
const CAPTION_SECONDS = 8;

export interface RunJob extends ProgressJob {
  updated_at: string;
}
export interface RunCandidate {
  status: string;
  updated_at: string;
}
export interface RunProgressInput {
  /** The jobs that each write one set. */
  sets: RunJob[];
  /** The candidates those sets have so far. */
  candidates: RunCandidate[];
  candidatesPerSet: number;
  /** The languages the playbook posts in. */
  locales: string[];
}

export function runTrack({ sets, candidates, candidatesPerSet, locales }: RunProgressInput, now: number): ProgressTrack {
  const translated = locales.filter((l) => !isMasterLocale(l)).length;
  const drawSet = (DRAW_SECONDS * Math.max(1, locales.length) + TRANSLATE_SECONDS * translated) * candidatesPerSet;
  const captionEach = CAPTION_SECONDS * (1 + translated);

  const finished = sets.filter((j) => j.status === "done" || j.status === "failed").length;
  const captioned = candidates.filter((c) => c.status !== "generating").length;
  const captions = Math.max(candidates.length, captioned + (sets.length - finished) * candidatesPerSet);
  const total = sets.length * (WRITE_SECONDS + drawSet) + captions * captionEach;
  const done = finished * (WRITE_SECONDS + drawSet) + captioned * captionEach;
  const track = (label: string, before: number, step: number, elapsed: number, waiting = false): ProgressTrack => ({
    label,
    before,
    step,
    after: Math.max(0, total - before - step),
    elapsed,
    waiting,
  });

  const which = sets.length > 1 ? `Set ${finished + 1} of ${sets.length}: ` : "";
  const current = sets.find((j) => j.status === "running");
  if (current) {
    const p = current.progress;
    if (p?.step !== "slides") return track(`${which}writing the slides`, done, WRITE_SECONDS, secondsSince(p?.at ?? current.locked_at, now));
    const of = Math.max(1, p.of ?? 1);
    const drawn = Math.min(p.done ?? 0, of - 1);
    const each = drawSet / of;
    const label = `${which}drawing ${translated ? "and translating " : ""}the slides`;
    return track(label, done + WRITE_SECONDS + drawn * each, each, secondsSince(p.at, now));
  }
  const queued = sets.find((j) => j.status === "queued");
  if (queued) return track(queuedLabel(queued), done, WRITE_SECONDS, 0, true);
  const last = [...sets, ...candidates.filter((c) => c.status !== "generating")].map((x) => x.updated_at).sort().at(-1);
  const n = Math.min(captioned + 1, captions);
  return track(`Writing the captions: ${n} of ${captions}`, done, captionEach, secondsSince(last, now));
}
