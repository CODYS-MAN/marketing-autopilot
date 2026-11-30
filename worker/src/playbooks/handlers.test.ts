import { describe, expect, it } from "vitest";
import { openRunCount } from "./handlers";

const brief = (group: string, status: string, variants: string[]) => ({ candidate_group: group, status, variants: variants.map((s) => ({ status: s })) });

describe("openRunCount", () => {
  it("counts runs still waiting for a pick", () => {
    expect(
      openRunCount([
        // waiting: both candidates pending
        brief("a", "ready", ["pending_review", "pending_review"]),
        brief("a", "ready", ["pending_review"]),
        // picked: one candidate scheduled, the other rejected
        brief("b", "ready", ["scheduled"]),
        brief("b", "ready", ["rejected"]),
        // still generating counts as waiting
        brief("c", "generating", []),
        // everything rejected: not waiting
        brief("d", "ready", ["rejected", "rejected"]),
      ]),
    ).toBe(2);
  });
  it("ignores briefs without a run", () => {
    expect(openRunCount([{ candidate_group: null, status: "ready", variants: [{ status: "pending_review" }] }])).toBe(0);
  });
});
