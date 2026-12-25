import { describe, expect, it } from "vitest";
import { asksToSwipe, compareFormats, type FormatPost, reelTimeline, type Slide, slideSeconds, slidesAskingToSwipe, staysOf } from "./index";

const slide = (text: string): Slide => ({ layout: "x", fields: [{ name: "headline", value: text }] });

describe("reel timing", () => {
  it("works out how long the slides of an older Reel stay", () => {
    expect(staysOf({ seconds: 9, stays: [4, 4.55] }, null, 2)).toEqual([4, 4.55]);
    const slides = [slide("Hi"), slide("a".repeat(200)), slide("Bye")];
    const seconds = reelTimeline(slides.map(slideSeconds)).total;
    staysOf({ seconds }, slides, 3).forEach((s, i) => expect(s).toBeCloseTo(slideSeconds(slides[i])));
    expect(reelTimeline(staysOf({ seconds: 20 }, null, 4)).total).toBeCloseTo(20);
  });

  it("shows a slide longer the more it says, within limits", () => {
    const [short, medium, long] = [slide("Hi"), slide("a".repeat(200)), slide("a".repeat(2000))].map(slideSeconds) as [number, number, number];
    expect(short).toBe(2.5);
    expect(medium).toBeGreaterThan(short);
    expect(long).toBe(5);
    expect(long).toBeGreaterThan(medium);
  });

  it("falls back to a fixed time when the text is unknown", () => {
    expect(slideSeconds(undefined)).toBe(3.5);
    expect(slideSeconds({ layout: "x", fields: [] })).toBe(3.5);
  });

  it("puts one page turn between slides", () => {
    expect(reelTimeline([3, 4, 5], 0.5)).toEqual({ turns: [3, 7.5], total: 13 });
    expect(reelTimeline([3], 0.5)).toEqual({ turns: [], total: 3 });
  });
});

describe("asking to swipe", () => {
  it("finds instructions, not mentions", () => {
    for (const t of ["Swipe to see why.", "Under 8 minutes a day. Swipe for the plan.", "Swipe →", "Keep swiping", "Ready?\nSwipe"]) expect(asksToSwipe(t), t).toBe(true);
    for (const t of ["It just happens, one swipe at a time.", "Decide once, not every swipe", "Upload slides or a reading."]) expect(asksToSwipe(t), t).toBe(false);
  });

  it("sees through highlights and numbers slides from 1", () => {
    expect(slidesAskingToSwipe([slide("Hook"), slide("Math. [[Swipe]] for more")])).toEqual([2]);
  });
});

describe("carousel vs reel", () => {
  const post = (briefId: string, kind: string, views: number | null, accountId = "a"): FormatPost => ({ briefId, accountId, kind, views, reach: views });

  it("averages each format and compares the same slides on the same account", () => {
    const c = compareFormats([
      post("1", "carousel", 10),
      post("1", "reel", 100),
      post("2", "carousel", 30),
      post("2", "reel", 20),
      post("3", "reel", 300), // uploaded: no carousel
      post("4", "carousel", null), // no numbers yet
      post("4", "reel", 50),
      post("1", "reel", 999, "b"), // another account
    ]);
    expect(c.carousel).toEqual({ posts: 3, views: 20, reach: 20 });
    expect(c.reel.posts).toBe(5);
    expect(c.pairs).toEqual({ count: 2, carouselViews: 20, reelViews: 60, reelWins: 1 });
  });

  it("has nothing to say without numbers", () => {
    expect(compareFormats([post("1", "carousel", null)])).toEqual({
      carousel: { posts: 1, views: null, reach: null },
      reel: { posts: 0, views: null, reach: null },
      pairs: { count: 0, carouselViews: 0, reelViews: 0, reelWins: 0 },
    });
  });
});
