import { describe, expect, it } from "vitest";
import { assignSlots, isOnSlot, nextFreeSlot, PostingSlotsSchema, slotCandidates } from "./slotting";

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

describe("nextFreeSlot", () => {
  const slots = [{ time: "18:00" }, { time: "09:00" }];

  it("returns the next slot later today in the account timezone", () => {
    // 2026-11-04 10:00 in Madrid (UTC+1) = 09:00Z → next is 18:00 Madrid = 17:00Z
    const after = new Date("2026-11-04T09:00:00Z");
    expect(iso(nextFreeSlot({ slots, timeZone: "Europe/Madrid", taken: [], after }))).toBe("2026-11-04T17:00:00.000Z");
  });

  it("rolls to tomorrow and skips taken slots", () => {
    const after = new Date("2026-11-04T18:00:00Z"); // 19:00 Madrid
    const taken = [new Date("2026-11-05T08:00:00Z")]; // tomorrow 09:00 Madrid
    expect(iso(nextFreeSlot({ slots, timeZone: "Europe/Madrid", taken, after }))).toBe("2026-11-05T17:00:00.000Z");
  });

  it("treats posts within minGap as conflicting", () => {
    const after = new Date("2026-11-04T09:00:00Z");
    const taken = [new Date("2026-11-04T17:30:00Z")];
    expect(iso(nextFreeSlot({ slots, timeZone: "Europe/Madrid", taken, after, minGapMinutes: 60 }))).toBe(
      "2026-11-05T08:00:00.000Z",
    );
    expect(iso(nextFreeSlot({ slots, timeZone: "Europe/Madrid", taken, after, minGapMinutes: 15 }))).toBe(
      "2026-11-04T17:00:00.000Z",
    );
  });

  it("respects lead time", () => {
    const after = new Date("2026-11-04T16:30:00Z"); // 17:30 Madrid, 18:00 is only 30 min away
    expect(iso(nextFreeSlot({ slots, timeZone: "Europe/Madrid", taken: [], after, leadMinutes: 60 }))).toBe(
      "2026-11-05T08:00:00.000Z",
    );
  });

  it("honours weekday restrictions (0 = Sunday)", () => {
    // 2026-11-06 is a Friday. Slot only on Mon (1) → 2026-11-09.
    const after = new Date("2026-11-06T12:00:00Z");
    const r = nextFreeSlot({ slots: [{ time: "12:00", days: [1] }], timeZone: "America/New_York", taken: [], after });
    expect(iso(r)).toBe("2026-11-09T17:00:00.000Z"); // 12:00 EST = 17:00Z
  });

  it("handles DST transitions (US fall back on 2026-11-01)", () => {
    const after = new Date("2026-10-31T14:00:00Z"); // 10:00 EDT, today's 09:00 already passed
    const [a, b] = assignSlots({ slots: [{ time: "09:00" }], timeZone: "America/New_York", taken: [], after }, 2);
    expect(iso(a)).toBe("2026-11-01T14:00:00.000Z"); // EST already (after 2am fall-back)
    expect(iso(b)).toBe("2026-11-02T14:00:00.000Z");
    const pre = nextFreeSlot({ slots: [{ time: "09:00" }], timeZone: "America/New_York", taken: [], after: new Date("2026-10-30T12:00:00Z") });
    expect(iso(pre)).toBe("2026-10-30T13:00:00.000Z"); // EDT (UTC-4)
  });

  it("finds a slot that is 'yesterday' locally but in the future in UTC", () => {
    // 2026-11-05 03:00Z = 2026-11-04 17:00 in Los Angeles. Slot 18:00 LA = 02:00Z on 11-05... (already past)
    // Use Pacific/Kiritimati (UTC+14) vs Pacific/Pago_Pago (UTC-11)
    const after = new Date("2026-11-05T05:00:00Z"); // 18:00 on 11-04 in Pago Pago
    const r = nextFreeSlot({ slots: [{ time: "20:00" }], timeZone: "Pacific/Pago_Pago", taken: [], after });
    expect(iso(r)).toBe("2026-11-05T07:00:00.000Z");
  });

  it("returns null without slots or when the horizon is full", () => {
    const after = new Date("2026-11-04T00:00:00Z");
    expect(nextFreeSlot({ slots: [], timeZone: "UTC", taken: [], after })).toBeNull();
    const taken = Array.from({ length: 5 }, (_, i) => new Date(Date.UTC(2026, 10, 4 + i, 9)));
    expect(nextFreeSlot({ slots: [{ time: "09:00" }], timeZone: "UTC", taken, after, horizonDays: 3 })).toBeNull();
  });

  it("dedupes identical slot definitions", () => {
    const after = new Date("2026-11-04T00:00:00Z");
    const c = [...slotCandidates([{ time: "09:00" }, { time: "09:00" }], "UTC", after, 0)];
    expect(c.map((d) => d.toISOString())).toEqual(["2026-11-03T09:00:00.000Z", "2026-11-04T09:00:00.000Z"]);
  });
});

describe("assignSlots", () => {
  it("gives each new post its own slot", () => {
    const after = new Date("2026-11-04T00:00:00Z");
    const r = assignSlots({ slots: [{ time: "09:00" }, { time: "18:00" }], timeZone: "UTC", taken: [], after }, 3);
    expect(r.map(iso)).toEqual(["2026-11-04T09:00:00.000Z", "2026-11-04T18:00:00.000Z", "2026-11-05T09:00:00.000Z"]);
  });
});

describe("slot helpers", () => {
  it("validates slot JSON", () => {
    expect(PostingSlotsSchema.safeParse([{ time: "09:30", days: [1, 2] }]).success).toBe(true);
    expect(PostingSlotsSchema.safeParse([{ time: "9:30" }]).success).toBe(false);
    expect(PostingSlotsSchema.safeParse([{ time: "24:00" }]).success).toBe(false);
    expect(PostingSlotsSchema.safeParse([{ time: "10:00", days: [7] }]).success).toBe(false);
  });
  it("isOnSlot", () => {
    const slots = [{ time: "09:00", days: [0] }]; // Sundays
    expect(isOnSlot(new Date("2026-11-08T09:00:00Z"), slots, "UTC")).toBe(true);
    expect(isOnSlot(new Date("2026-11-09T09:00:00Z"), slots, "UTC")).toBe(false);
  });
});

describe("datetime-local helpers", () => {
  it("round-trips in the account timezone", async () => {
    const { toLocalInputValue, fromLocalInputValue } = await import("./slotting");
    const at = new Date("2026-11-04T17:00:00Z");
    expect(toLocalInputValue(at, "Europe/Madrid")).toBe("2026-11-04T18:00");
    expect(fromLocalInputValue("2026-11-04T18:00", "Europe/Madrid")?.toISOString()).toBe(at.toISOString());
    expect(fromLocalInputValue("garbage", "UTC")).toBeNull();
  });
});
