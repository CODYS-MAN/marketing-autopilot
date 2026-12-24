import type { Job } from "@ma/core";
import { describe, expect, it } from "vitest";
import type { Db } from "./db";
import { type Handler, progressReporter, runLanes, runOne } from "./jobs";

/** Records `from(table).update(patch).eq(col, val)` calls. */
function fakeDb() {
  const updates: { table: string; patch: Record<string, unknown> }[] = [];
  const db = {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => ({
        eq: () => {
          updates.push({ table, patch });
          const done = Promise.resolve({ error: null });
          return Object.assign(done, { eq: () => done });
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

describe("keeping the lock", () => {
  it("renews it while the job runs and stops afterwards, also when it fails at once", async () => {
    const { db, updates } = fakeDb();
    const beats = () => updates.filter((u) => u.patch.locked_at).length;
    const slow: Handler = async () => new Promise((r) => setTimeout(r, 60));
    await runOne(db, job(), { workerId: "w", pollMs: 1, heartbeatMs: 10, handlers: { publish_variant: slow } });
    expect(beats()).toBeGreaterThanOrEqual(3);
    await runOne(db, job(), { workerId: "w", pollMs: 1, heartbeatMs: 10, handlers: { publish_variant: () => { throw new Error("no key"); } } });
    const after = beats();
    await new Promise((r) => setTimeout(r, 40));
    expect(beats()).toBe(after);
  });
});

describe("runLanes", () => {
  it("runs quick jobs side by side while one slow job at a time is going", async () => {
    const { db: base } = fakeDb();
    const queue = [
      job({ id: 1, type: "generate_playbook_posts" }), job({ id: 2, type: "make_reel" }),
      job({ id: 3, type: "generate_captions" }), job({ id: 4, type: "publish_variant" }),
    ];
    const claim = async (_: string, a: { p_types: string[] }) => {
      const i = queue.findIndex((j) => a.p_types.includes(j.type));
      return { data: i < 0 ? [] : queue.splice(i, 1), error: null };
    };
    const db = Object.assign(base, { rpc: claim }) as unknown as Db;
    const stop = new AbortController();
    const seen: string[] = [];
    let left = 4;
    const take = (ms: number): Handler => async (j) => {
      seen.push(`${j.id}+`);
      await new Promise((r) => setTimeout(r, ms));
      seen.push(`${j.id}-`);
      if (--left === 0) stop.abort();
    };
    await runLanes(db, {
      workerId: "w", pollMs: 5, fast: 2, signal: stop.signal,
      handlers: { generate_playbook_posts: take(60), make_reel: take(5), generate_captions: take(20), publish_variant: take(20) },
    });
    expect(seen.slice(0, 3).sort()).toEqual(["1+", "3+", "4+"]);
    expect(seen.indexOf("3-")).toBeLessThan(seen.indexOf("1-"));
    expect(seen.indexOf("2+")).toBeGreaterThan(seen.indexOf("1-"));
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
