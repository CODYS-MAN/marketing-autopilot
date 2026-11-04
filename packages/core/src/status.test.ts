import { describe, expect, it } from "vitest";
import { assertTransition, canTransition, VARIANT_STATUSES, VARIANT_TRANSITIONS } from "./status";
import { backoffDelayMs } from "./backoff";

describe("variant status machine", () => {
  it("follows the happy path", () => {
    const path = ["draft", "pending_review", "approved", "scheduled", "publishing", "published"] as const;
    for (let i = 0; i < path.length - 1; i++) expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
  });
  it("never reaches scheduled/publishing/published without approval", () => {
    for (const from of ["draft", "pending_review", "rejected"] as const) {
      expect(canTransition(from, "scheduled")).toBe(false);
      expect(canTransition(from, "publishing")).toBe(false);
      expect(canTransition(from, "published")).toBe(false);
    }
    expect(canTransition("approved", "publishing")).toBe(false);
    // only `scheduled` can enter publishing
    const intoPublishing = VARIANT_STATUSES.filter((s) => canTransition(s, "publishing"));
    expect(intoPublishing).toEqual(["scheduled"]);
    const intoScheduled = VARIANT_STATUSES.filter((s) => canTransition(s, "scheduled"));
    expect(intoScheduled.sort()).toEqual(["approved", "publishing"]);
  });
  it("published is terminal", () => {
    expect(VARIANT_TRANSITIONS.published).toEqual([]);
    expect(() => assertTransition("published", "draft")).toThrow(/Illegal/);
  });
});

describe("backoffDelayMs", () => {
  it("grows exponentially and caps", () => {
    const mid = () => 0.5;
    expect(backoffDelayMs(1, { baseMs: 1000, random: mid })).toBe(750);
    expect(backoffDelayMs(2, { baseMs: 1000, random: mid })).toBe(1500);
    expect(backoffDelayMs(3, { baseMs: 1000, random: mid })).toBe(3000);
    expect(backoffDelayMs(20, { baseMs: 1000, maxMs: 10_000, random: () => 1 })).toBe(10_000);
    expect(backoffDelayMs(20, { baseMs: 1000, maxMs: 10_000, random: () => 0 })).toBe(5_000);
  });
});

describe("Postgres status guard", () => {
  it("allows exactly the same transitions as the TypeScript machine", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(__dirname, "../../../supabase/migrations");
    const sql = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
    const fn = sql.slice(sql.indexOf("function public.variant_transition_allowed"));
    const body = fn.slice(0, fn.indexOf("$$;", fn.indexOf("$$") + 2));
    const fromSql: Record<string, string[]> = {};
    for (const m of body.matchAll(/when '(\w+)'\s+then (false|p_to in \(([^)]*)\))/g)) {
      fromSql[m[1]!] = m[2] === "false" ? [] : [...m[3]!.matchAll(/'(\w+)'/g)].map((x) => x[1]!);
    }
    for (const s of VARIANT_STATUSES) {
      expect(fromSql[s]?.slice().sort(), `transitions from ${s}`).toEqual([...VARIANT_TRANSITIONS[s]].sort());
    }
  });
});
