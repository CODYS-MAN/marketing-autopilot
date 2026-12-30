import { describe, expect, it } from "vitest";
import { addReach, agesWords, chosenAges, chosenGender, chosenWords, competitorAudiences, peopleWords, reachedPeople, shareWithin } from "./audience";
import type { AgeReach, ReachByAge } from "./types";

const n = (women: number, men = 0, unknown = 0): AgeReach => ({ men, women, unknown });

describe("who ads reached", () => {
  it("adds up ages, women and the ages most people have", () => {
    const p = reachedPeople({ "18-24": n(400, 100), "25-34": n(200, 100), "35-44": n(50, 50), "65+": n(50, 50) })!;
    expect(p.total).toBe(1000);
    expect(p.ages.map((a) => a.share)).toEqual([0, 0.5, 0.3, 0.1, 0, 0, 0.1]);
    expect(p.women).toBe(0.7);
    expect(p.mostly).toEqual({ from: "18-24", to: "25-34", share: 0.8 });
    expect(peopleWords(p)).toBe("80% aged 18 to 34, 70% women");
    expect(shareWithin(p, 18, 34)).toBeCloseTo(0.8);
    expect(shareWithin(p, 55, 65)).toBeCloseTo(0.1);
  });
  it("takes the narrowest ages, and of two equal ones the larger", () => {
    expect(reachedPeople({ "18-24": n(100), "25-34": n(800), "35-44": n(100) })!.mostly).toMatchObject({ from: "25-34", to: "25-34" });
    expect(reachedPeople({ "18-24": n(300), "25-34": n(500), "35-44": n(320) })!.mostly).toMatchObject({ from: "25-34", to: "35-44" });
  });
  it("says nothing about a handful of people, and nothing about gender Meta doesn't give", () => {
    expect(reachedPeople({})).toBeNull();
    expect(reachedPeople({ "18-24": n(499) })).toBeNull();
    const teens = reachedPeople({ "13-17": n(0, 0, 600) })!;
    expect(teens.women).toBeNull();
    expect(peopleWords(teens)).toBe("100% aged 13 to 17");
  });
  it("adds two ads without changing either", () => {
    const a: ReachByAge = { "18-24": n(1, 2, 3) };
    expect(addReach(a, { "18-24": n(1), "65+": n(5) })).toEqual({ "18-24": n(2, 2, 3), "65+": n(5) });
    expect(a).toEqual({ "18-24": n(1, 2, 3) });
  });
});

describe("what a competitor chose", () => {
  it("puts Meta's ages and gender in words", () => {
    expect(chosenAges({ ages: ["18", "65+"] })).toBe("18 and older");
    expect(chosenAges({ ages: ["18", "65"] })).toBe("18 and older");
    expect(chosenAges({ ages: ["13", "65+"] })).toBe("all ages");
    expect(chosenAges({ ages: ["25", "44"] })).toBe("25 to 44");
    expect(chosenAges({})).toBeNull();
    expect(agesWords(21, 21)).toBe("21");
    expect([undefined, "All", "Women", "male"].map(chosenGender)).toEqual([null, "everyone", "women", "men"]);
  });
  it("lists one competitor's choices by the number of ads", () => {
    const row = { brand_id: "b", competitor_id: "c" };
    const [c, other] = competitorAudiences(
      [{ id: "c", name: "Opal: Screen Time Control" }, { id: "d", name: "Shale" }],
      [{ ...row, ages: ["18", "65+"], gender: "All", ads: 1000 }, { ...row, ages: ["18", "65"], gender: "All", ads: 56 }, { ...row, ages: ["25", "65+"], gender: null, ads: 22 }],
      [{ ...row, age: "25-34", ...n(300, 300) }],
    );
    expect(c).toMatchObject({ competitor: "Opal", ages: [{ ages: "18 and older", ads: 1056 }, { ages: "25 and older", ads: 22 }], genders: [{ gender: "everyone", ads: 1056 }] });
    expect(chosenWords(c!.ages)).toBe("18 and older (1,056 ads), 25 and older (22)");
    expect(chosenWords(c!.genders)).toBe("everyone");
    expect(c!.reached!.total).toBe(600);
    expect(other).toMatchObject({ ages: [], genders: [], reached: null });
  });
});
