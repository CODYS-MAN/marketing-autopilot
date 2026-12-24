import { describe, expect, it } from "vitest";
import { candidatesRequest } from "./designer";
import { openRunCount, painPointsToRun } from "./handlers";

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
  it("isn't held open by a Reel made from a rejected candidate", () => {
    const variants = [{ status: "rejected", kind: "carousel" }, { status: "pending_review", kind: "reel" }];
    expect(openRunCount([{ candidate_group: "a", status: "ready", variants }])).toBe(0);
  });
  it("ignores briefs without a run", () => {
    expect(openRunCount([{ candidate_group: null, status: "ready", variants: [{ status: "pending_review" }] }])).toBe(0);
  });
});

describe("painPointsToRun", () => {
  const forPoint = (point: string, group: string, status: string, variants: string[]) => ({ ...brief(group, status, variants), pain_point_id: point });
  it("skips pain points whose earlier set still waits for a pick", () => {
    expect(
      painPointsToRun(
        ["p1", "p2", "p3", "p4"],
        [
          forPoint("p1", "a", "ready", ["pending_review"]), // waiting
          forPoint("p2", "b", "ready", ["scheduled"]), // picked
          forPoint("p2", "b", "ready", ["rejected"]),
          forPoint("p3", "c", "ready", ["rejected", "rejected"]), // "None of these"
          forPoint("p1", "d", "generating", []), // also waiting
        ],
      ),
    ).toEqual({ ready: ["p2", "p3", "p4"], waiting: ["p1"] });
  });
});

describe("candidatesRequest", () => {
  const topic = { audience: "Students", audienceDescription: "Preparing for finals", painPoint: "Opens TikTok instead of revising" };
  it("puts the audience and pain point in the request", () => {
    const text = candidatesRequest({ count: 3, date: "2026-12-01", recent: [], topic });
    expect(text).toContain("Write 3 candidate carousels for 2026-12-01, all for this audience and this pain point");
    expect(text).toContain("<audience>Students</audience>");
    expect(text).toContain("<who_they_are>Preparing for finals</who_they_are>");
    expect(text).toContain("<pain_point>Opens TikTok instead of revising</pain_point>");
  });
  it("lists earlier angles so the next set doesn't repeat them", () => {
    const text = candidatesRequest({ count: 2, date: "2026-12-01", recent: [{ title: "Phone in another room", angle: "Distance beats willpower" }], topic });
    expect(text).toContain("Recent carousels about this pain point (don't repeat their angle or hook):\n- Phone in another room: Distance beats willpower");
  });
  it("keeps the plain request for playbooks that use their own brief", () => {
    expect(candidatesRequest({ count: 1, date: "2026-12-01", recent: [] })).toBe(
      "Write 1 candidate carousel for 2026-12-01. Each candidate takes a clearly different angle or topic, so the reviewer has a real choice.",
    );
  });
});
