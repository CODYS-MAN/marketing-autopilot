import { describe, expect, it } from "vitest";
import { competitorAudiences } from "../ads/audience";
import type { AgeReach } from "../ads/types";
import { type AudienceIdeasAnswer, audiencesIssues, type AudiencesContext, audiencesRequest, audiencesSystem, audienceText, checkedAudiences, termsOf } from "./audiences";
import { groupMessages, type PlanAd } from "./messages";

const brand = { name: "Flashblock", product_facts: "Flashcards that unlock apps.", voice: "", banned_claims: ["free"], cta: "Get Flashblock" };
const people = (women: number, men = 0): AgeReach => ({ men, women, unknown: 0 });
let id = 0;
const ad = (o: Partial<PlanAd>): PlanAd => ({
  id: `ad-${++id}`, competitor_id: "opal", provider: "meta_ad_library", platform: "meta", external_id: String(id), bodies: ["Five more minutes in bed. It is never five."], link_titles: [], format: "video",
  started_on: "2026-10-01", stops_on: null, active: true, reach_eu: 1000, reach_uk: null, reach_br: null, reach_by_country: { DE: 1000 }, reach_by_age: { "25-34": people(400, 600) }, targeting: { ages: ["18", "65+"], gender: "All" }, cta: "", landing_url: "", hook: "", link_url: "", last_seen_at: "2026-12-29T03:00:00Z", ...o,
});
const names = [{ id: "opal", name: "Opal: Screen Time" }, { id: "quiz", name: "Quizlet" }];
const row = (competitor_id: string) => ({ brand_id: "b", competitor_id });
const context: AudiencesContext = {
  brand,
  messages: groupMessages([ad({}), ad({}), ad({ bodies: ["Work without your phone"] }), ad({ competitor_id: "quiz", bodies: ["Pass the exam"], started_on: "2026-11-01" })], names).messages,
  competitors: competitorAudiences(names, [{ ...row("opal"), ages: ["18", "65+"], gender: "All", ads: 3 }], [
    { ...row("opal"), age: "18-24", ...people(200) }, { ...row("opal"), age: "25-34", ...people(600) },
    // Under 18: never counted in a share.
    { ...row("quiz"), age: "13-17", ...people(500) }, { ...row("quiz"), age: "18-24", ...people(400) }, { ...row("quiz"), age: "35-44", ...people(100) },
  ]),
  ours: [{ name: "Students", description: "At university", pains: ["I scroll before I study"] }],
  users: [{ competitor_id: "quiz", app: "Quizlet", reviews: 40, traits: [1, 2].map((n) => ({ n, kind: "who" as const, what: n === 1 ? "Teachers" : "Nursing students", reviews: 5, quote: "As a nursing student", country: "us", date: "2026-11-01" })) }],
};
const no = (text: string) => context.messages.find((m) => m.text.startsWith(text))!.n;
const [five, work, exam] = [no("Five"), no("Work"), no("Pass")];
const audience = (o: Partial<AudienceIdeasAnswer["audiences"][number]> = {}): AudienceIdeasAnswer["audiences"][number] => ({
  name: "Exam season students", who: "Students a month before exams", age_from: "18", age_to: "24", message: "Learn first, then scroll", why_us: "Cards unlock apps", basis: "same", evidence: "Suggests exams matter", messages: [exam], users: [2, 9], interests: ["Medical school"], ours: "students ", ...o,
});
const answer = (o: Partial<AudienceIdeasAnswer> = {}): AudienceIdeasAnswer => ({
  summary: "Start with students.", speaks_to: [{ competitor: 1, groups: [{ who: "People in bed", messages: [five] }] }, { competitor: 2, groups: [{ who: "Students", messages: [exam] }] }],
  audiences: [audience(), audience({ name: "Bedtime scrollers", age_from: "25", age_to: "34", messages: [five], ours: "" }), audience({ name: "Late learners", basis: "gap", age_to: "65", messages: [], ours: "" })], ...o,
});

describe("suggested audiences", () => {
  it("tells Claude what is known about the people, and what it must not do", () => {
    const text = audiencesRequest(context);
    expect(text).toContain("1. Opal: chose ages: 18 and older; chose gender: everyone; reached: 75% aged 25 to 34, 100% women");
    expect(text).toContain("- Students: At university They struggle with: I scroll before I study");
    expect(audiencesSystem(brand)).toContain("Adults only");
    expect(text).toContain("2. Who they are: Nursing students (5 reviews)");
    expect(audiencesRequest({ ...context, users: [] })).toContain("(no reviews that say anything)");
  });
  it("accepts a sound answer and counts the shares itself", () => {
    expect(audiencesIssues(answer(), context)).toEqual([]);
    const r = checkedAudiences(answer(), context);
    expect(r.audiences.map((a) => [a.n, a.age_min, a.age_max, a.ours, a.basis])).toEqual([[1, 18, 24, "Students", "same"], [2, 25, 34, null, "same"], [3, 18, 65, null, "gap"]]);
    // 400 of Quizlet's 500 adults; its 500 people under 18 don't count.
    expect(r.audiences[0]!.reached.map((x) => [x.competitor, x.share])).toEqual([["Opal", 0.25], ["Quizlet", 0.8]]);
    expect(r.audiences[2]!.reached).toEqual([]);
    expect(r.audiences[2]!.signal).toBe("low");
    expect(r.audiences[0]!.users).toEqual([2]);
    expect(r.users).toEqual(context.users);
    expect(termsOf(answer(), r.audiences)[0]).toEqual({ n: 1, name: "Exam season students", who: "Students a month before exams", terms: ["Medical school"] });
    // Only what is cited is kept, and the numbers still point to it.
    expect(r.messages).toHaveLength(2);
    expect(r.messages[r.audiences[1]!.messages[0]! - 1]!.text).toContain("Five");
    expect(r.messages[r.speaks_to[1]!.groups[0]!.messages[0]! - 1]!.text).toContain("Pass");
  });
  it("sends back what doesn't hold", () => {
    const issues = audiencesIssues(answer({
      speaks_to: [{ competitor: 1, groups: [{ who: "Students", messages: [exam] }] }, { competitor: 9, groups: [] }],
      audiences: [audience({ age_from: "45", age_to: "24", message: "Free for everybody" }), audience({ messages: [99], evidence: "Their CTR is high" })],
    }), context).join("\n");
    for (const part of ["Send 3 to 4", "same name", "no competitor number 9", "no message of this competitor", "youngest age is higher", 'contains "free"', "so it's a gap", "aren't public"]) expect(issues).toContain(part);
  });
  it("drops what is still wrong the second time", () => {
    const r = checkedAudiences(answer({
      speaks_to: [{ competitor: 1, groups: [{ who: "Students", messages: [exam, work] }] }],
      audiences: [audience({ messages: [99], evidence: "Their CTR is high" }), audience({ age_from: "45", age_to: "24" })],
    }), context);
    expect(r.audiences).toHaveLength(1);
    expect(r.audiences[0]).toMatchObject({ basis: "gap", signal: "low", messages: [], evidence: "" });
    expect(r.speaks_to).toEqual([{ competitor_id: "opal", competitor: "Opal", groups: [{ who: "Students", messages: [1] }] }]);
    expect(r.messages[0]!.text).toBe("Work without your phone");
  });
  it("starts a list of ads with their words", () => {
    expect(audienceText({ name: "Students", who: "Before exams" })).toBe("Students: Before exams");
    expect(audienceText({ name: "S", who: "x".repeat(900) })).toHaveLength(500);
  });
});
