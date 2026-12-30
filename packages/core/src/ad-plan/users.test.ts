import { describe, expect, it } from "vitest";
import type { StoreReview } from "../research/app-store";
import { checkedInterests, interestsRequest, interestTerms, narrowEnough, sizeWords, usedInterests } from "./interests";
import { checkedUsers, isPrivate, pickUserReviews, type ReviewedApp, type UsersAnswer, usersPart, usersRequest } from "./users";

let id = 0;
const review = (body: string, o: Partial<StoreReview> = {}): StoreReview => ({ id: String(++id), country: "us", rating: 5, title: "Great", body, date: "2026-11-01", ...o });
const now = new Date("2026-12-30T00:00:00Z");
const long = "This has a very nice design and it works every single time I open it, which I really like a lot.";
const apps: ReviewedApp[] = [
  { competitor_id: "quiz", name: "Quizlet", reviews: [review(long), review("As a nursing student I use it before every exam."), review("I'm in nursing school and learn on the bus."), review("I am a nurse", { date: "2020-01-01" }), review("Nice")] },
  { competitor_id: null, name: "Anki", reviews: [review("I'm learning Japanese and I have ADHD, so this helps me a lot.")] },
  { competitor_id: "shale", name: "Shale", reviews: [] },
];
const reviews = pickUserReviews(apps, now);
const no = (part: string) => reviews.findIndex((r) => r.text.includes(part)) + 1;
const finding = (o: Partial<UsersAnswer["apps"][number]["findings"][number]> = {}): UsersAnswer["apps"][number]["findings"][number] => ({ kind: "who", what: "Nursing students", reviews: [no("before every exam"), no("on the bus")], quotes: [{ review: no("before every exam"), text: "As a nursing student I use it" }], ...o });

describe("who uses similar apps", () => {
  it("reads recent reviews, those about the writer first, from every app in turn", () => {
    expect(reviews.map((r) => r.app)).toEqual([0, 1, 0, 0]);
    expect(reviews[0]!.text).toContain("nursing student");
    expect(reviews[3]!.text).toContain("nice design");
    expect(usersRequest(apps, reviews)).toContain('app="2">Great. I\'m learning Japanese');
    // Nothing was read of Shale, so nothing is asked about it.
    expect(usersRequest(apps, reviews)).not.toContain("Shale");
  });
  it("keeps what several people of that app say, with a quote that is really there", () => {
    const r = checkedUsers({ apps: [{ app: 1, findings: [finding({ kind: "wants", what: "Pass exams" }), finding(), finding({ what: "nursing students" })] }] }, apps, reviews);
    expect(r).toEqual([
      { competitor_id: "quiz", app: "Quizlet", reviews: 3, traits: [
        { n: 1, kind: "who", what: "Nursing students", reviews: 2, quote: "As a nursing student I use it", country: "us", date: "2026-11-01" },
        { n: 2, kind: "wants", what: "Pass exams", reviews: 2, quote: "As a nursing student I use it", country: "us", date: "2026-11-01" },
      ] },
      { competitor_id: null, app: "Anki", reviews: 1, traits: [] },
    ]);
    expect(usersPart(r)).toBe("Quizlet, 3 reviews read:\n1. Who they are: Nursing students (2 reviews)\n2. What they want: Pass exams (2 reviews)");
  });
  it("drops one person, made-up quotes, other apps' reviews and private matters", () => {
    const bad = [
      finding({ reviews: [no("before every exam")] }),
      finding({ quotes: [{ review: no("before every exam"), text: "I am a doctor and love it" }] }),
      finding({ reviews: [no("Japanese")], what: "Mixed" }),
      finding({ what: "People with ADHD" }),
    ];
    expect(checkedUsers({ apps: [{ app: 1, findings: bad }, { app: 2, findings: [finding({ what: "Learners", reviews: [no("Japanese"), 99], quotes: [{ review: no("Japanese"), text: "I have ADHD, so this helps me" }] })] }] }, apps, reviews).flatMap((u) => u.traits)).toEqual([]);
  });
  it("knows private matters from ordinary words", () => {
    for (const t of ["phone addiction", "Depression", "church groups"]) expect(isPrivate(t)).toBe(true);
    for (const t of ["add cards", "medical school", "transport", "Therapods"]) expect(isPrivate(t)).toBe(t === "Therapods");
  });
});

describe("interests from Meta's list", () => {
  const audiences = [{ n: 1, name: "Nurses", who: "In training", terms: ["Nursing", "Medical school", "depression"] }, { n: 2, name: "Workers", who: "At a desk", terms: ["Productivity", "nursing "] }];
  const found = [{ id: "1", name: "Nursing", low: 30_244_005, high: 35_566_950 }, { id: "2", name: "New York Yankees", low: 9_507_661, high: 11_181_010 }, { id: "3", name: "Productivity", low: null, high: null }];
  it("looks up every word once, taking turns", () => {
    expect(interestTerms(audiences)).toEqual(["Nursing", "Productivity", "Medical school"]);
    expect(interestTerms([])).toEqual([]);
  });
  it("offers Claude what Meta has, and keeps only that", () => {
    expect(interestsRequest(audiences, found)).toContain("1. Nursing (30 to 36 million people)");
    const answer = { audiences: [{ audience: 1, interests: [1, 1, 9] }, { audience: 2, interests: [3] }] };
    expect(checkedInterests(answer, 1, found)).toEqual([found[0]]);
    expect(checkedInterests(answer, 3, found)).toEqual([]);
  });
  it("leaves out interests that fit almost everybody", () => {
    expect(narrowEnough([...found, { id: "4", name: "Pop music", low: 994_586_870, high: 1_169_634_160 }])).toEqual(found);
  });
  it("says sizes in words", () => {
    expect(["size unknown", "400,000 to 470,000 people", "1.1 to 1.2 billion people"]).toEqual([sizeWords(found[2]!), sizeWords({ low: 397_125, high: 467_020 }), sizeWords({ low: 1_100_000_000, high: 1_169_634_160 })]);
  });
  it("leaves out what a person unticked", () => {
    expect(usedInterests([{ ...found[0]!, off: true }, found[2]!])).toEqual([found[2]]);
    expect(usedInterests(undefined)).toEqual([]);
  });
});
