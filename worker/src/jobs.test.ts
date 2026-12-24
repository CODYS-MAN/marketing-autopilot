import type { Job } from "@ma/core";
import { describe, expect, it } from "vitest";
import type { Db } from "./db";
import { progressReporter, runOne } from "./jobs";

/** Records `from(table).update(patch).eq(col, val)` calls. */
function fakeDb() {
  const updates: { table: string; patch: Record<string, unknown> }[] = [];
  const db = {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => ({
        eq: async () => {
          updates.push({ table, patch });
          return { error: null };
        },
      }),
    }),
  } as unknown as Db;
  return { db, updates };
}

const job = (over: Partial<Job> = {}): Job => ({
  id: 1, owner_id: "u", type: "publish_variant", payload: { variant_id: "v" }, status: "running",
  run_at: new Date().toISOString(), attempts: 1, max_attempts: 3, locked_at: null, locked_by: "w",
  last_error: null, dedupe_key: null, progress: null, created_at: new Date().toISOString(), ...over,
});

describe("runOne", () => {
  it("marks done", async () => {
    const { db, updates } = fakeDb();
    await runOne(db, job(), { workerId: "w", pollMs: 1, handlers: { publish_variant: async () => ({ type: "done" }) } });
    expect(updates[0]!.patch).toMatchObject({ status: "done" });
  });
  it("re-queues retries with the requested delay", async () => {
    const { db, updates } = fakeDb();
    const before = Date.now();
    await runOne(db, job(), { workerId: "w", pollMs: 1, handlers: { publish_variant: async () => ({ type: "retry", reason: "x", delayMs: 60_000 }) } });
    const p = updates[0]!.patch;
    expect(p.status).toBe("queued");
    expect(new Date(p.run_at as string).getTime()).toBeGreaterThanOrEqual(before + 60_000);
  });
  it("reschedule does not consume an attempt", async () => {
    const { db, updates } = fakeDb();
    const at = new Date("2030-01-01T00:00:00Z");
    await runOne(db, job({ attempts: 2 }), { workerId: "w", pollMs: 1, handlers: { publish_variant: async () => ({ type: "reschedule", runAt: at }) } });
    expect(updates[0]!.patch).toMatchObject({ status: "queued", run_at: at.toISOString(), attempts: 1 });
  });
  it("retries thrown errors with backoff, then gives up", async () => {
    const { db, updates } = fakeDb();
    const gaveUp: string[] = [];
    const opts = {
      workerId: "w", pollMs: 1,
      handlers: { publish_variant: async () => { throw new Error("boom"); } },
      onGiveUp: async (_j: Job, m: string) => { gaveUp.push(m); },
    };
    await runOne(db, job({ attempts: 1 }), opts);
    expect(updates[0]!.patch).toMatchObject({ status: "queued", last_error: "boom" });
    await runOne(db, job({ attempts: 3 }), opts);
    expect(updates[1]!.patch).toMatchObject({ status: "failed", last_error: "boom" });
    expect(gaveUp).toEqual(["boom"]);
  });
  it("fails permanent errors immediately", async () => {
    const { db, updates } = fakeDb();
    class Perm extends Error {}
    await runOne(db, job({ attempts: 1 }), {
      workerId: "w", pollMs: 1, isPermanent: (e) => e instanceof Perm,
      handlers: { publish_variant: async () => { throw new Perm("bad input"); } },
    });
    expect(updates[0]!.patch).toMatchObject({ status: "failed" });
  });
});

describe("progressReporter", () => {
  it("saves the step, when it started and the count", async () => {
    const { db, updates } = fakeDb();
    await progressReporter(db, job())("slides", { done: 1, of: 6 });
    expect(updates[0]!.table).toBe("jobs");
    expect(updates[0]!.patch.progress).toMatchObject({ step: "slides", done: 1, of: 6, at: expect.any(String) });
  });
  it("doesn't fail the job when the report can't be saved", async () => {
    const db = { from: () => { throw new Error("offline"); } } as unknown as Db;
    await expect(progressReporter(db, job())("design")).resolves.toBeUndefined();
  });
});
