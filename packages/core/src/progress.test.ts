import { describe, expect, it } from "vitest";
import { type ProgressTrack, progressAt, type RunCandidate, type RunJob, runTrack, templateTrack } from "./progress";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const running = (step: string | null, s: number, extra = {}) => ({
  status: "running" as const,
  locked_at: ago(s + 5),
  last_error: null,
  progress: step ? { step, at: ago(s), ...extra } : null,
});

describe("progressAt", () => {
  const t: ProgressTrack = { label: "", before: 100, step: 100, after: 200, elapsed: 0, waiting: false };
  it("moves on with time and never reaches the next part by itself", () => {
    const at = [0, 50, 100, 200, 5000].map((e) => progressAt(t, e).percent);
    expect(at[0]).toBe(25);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(at[4]).toBeLessThan(50);
  });
  it("never claims to be finished", () => {
    expect(progressAt({ ...t, before: 5000, after: 0 }, 9999).percent).toBeLessThanOrEqual(99);
  });
  it("counts down, and says when a part takes much longer than usual", () => {
    expect(progressAt(t, 40)).toMatchObject({ secondsLeft: 260, slow: false });
    expect(progressAt(t, 400)).toMatchObject({ secondsLeft: 210, slow: true });
  });
  it("stands still while waiting", () => {
    expect(progressAt({ ...t, waiting: true }, 60)).toMatchObject({ percent: 25, secondsLeft: 300, slow: false });
  });
});

describe("templateTrack", () => {
  it("follows the worker's steps", () => {
    const design = templateTrack(running("design", 60), NOW);
    const improve = templateTrack(running("improve", 10), NOW);
    expect(design).toMatchObject({ label: "Step 1 of 4: Designing the slides", before: 0, elapsed: 60, waiting: false });
    expect(improve.label).toMatch(/^Step 3 of 4/);
    expect(progressAt(improve).percent).toBeGreaterThan(progressAt(design).percent);
  });
  it("starts at the first step before the first report", () => {
    expect(templateTrack(running(null, 5), NOW)).toMatchObject({ before: 0, elapsed: 10, waiting: false });
    expect(templateTrack(running("something else", 5), NOW)).toMatchObject({ before: 0 });
  });
  it("says when it waits, and when the last try failed", () => {
    const queued = { status: "queued" as const, locked_at: null, last_error: null, progress: null };
    expect(templateTrack(queued, NOW)).toMatchObject({ waiting: true, label: expect.stringMatching(/^In line/) });
    expect(templateTrack({ ...queued, last_error: "overloaded" }, NOW).label).toMatch(/last try/);
    expect(templateTrack(null, NOW)).toMatchObject({ waiting: true, label: "Building the template" });
  });
});

describe("runTrack", () => {
  const set = (over: Partial<RunJob>): RunJob => ({ status: "queued", locked_at: null, last_error: null, progress: null, updated_at: ago(30), ...over });
  const cand = (status: string, s = 20): RunCandidate => ({ status, updated_at: ago(s) });
  const base = { candidatesPerSet: 2, locales: ["en-US", "pl-PL", "es-ES"] };
  const percent = (sets: RunJob[], candidates: RunCandidate[]) => progressAt(runTrack({ ...base, sets, candidates }, NOW)).percent;

  it("names the set being written", () => {
    const sets = [set({ status: "done" }), set(running("write", 20)), set({})];
    expect(runTrack({ ...base, sets, candidates: [cand("generating"), cand("generating")] }, NOW)).toMatchObject({
      label: "Set 2 of 3: writing the slides",
      elapsed: 20,
    });
  });
  it("only ever moves forward through a run", () => {
    const g = cand("generating");
    const steps = [
      percent([set({}), set({})], []),
      percent([set(running("write", 60)), set({})], []),
      percent([set(running("slides", 5, { done: 0, of: 6 })), set({})], [g, g]),
      percent([set(running("slides", 5, { done: 5, of: 6 })), set({})], [g, g]),
      percent([set({ status: "done" }), set(running("write", 5))], [g, g]),
      percent([set({ status: "done" }), set({ status: "done" })], [g, g, g, g]),
      percent([set({ status: "done" }), set({ status: "done" })], [cand("ready"), cand("ready"), cand("ready"), g]),
    ];
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(new Set(steps).size).toBe(steps.length);
    expect(steps.at(-1)).toBeLessThan(100);
  });
  it("ends with the captions, counted from the last one finished", () => {
    const sets = [set({ status: "done", updated_at: ago(60) })];
    expect(runTrack({ ...base, sets, candidates: [cand("ready", 9), cand("generating")] }, NOW)).toMatchObject({
      label: "Writing the captions: 2 of 2",
      elapsed: 9,
    });
  });
  it("doesn't wait for captions of a set that failed", () => {
    const t = runTrack({ ...base, sets: [set({ status: "failed" }), set(running("write", 0))], candidates: [] }, NOW);
    expect(t.label).toBe("Set 2 of 2: writing the slides");
    expect(t.after).toBeGreaterThan(0);
  });
});
