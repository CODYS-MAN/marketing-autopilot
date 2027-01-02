import { describe, expect, it } from "vitest";
import { countsAds, isPromoted, shownStats } from "./post-stats";
import type { PostStats } from "./types";

const stats = (o: Partial<PostStats>): PostStats => ({
  variant_id: "v", fetched_at: "2027-01-02T05:00:00Z", views: 45, reach: 35, likes: 3, comments: 0, shares: 1, saves: 1, total_interactions: 7,
  avg_watch_ms: 27_094, skip_rate: 50, total_views: null, total_viewers: null, total_likes: null, total_comments: null, ...o,
});

describe("numbers of a promoted post", () => {
  it("shows the totals with ads, as Instagram's own app does, and leaves the rest", () => {
    const s = stats({ total_views: 1118, total_viewers: 939, total_likes: 72, total_comments: 0 });
    expect(isPromoted(s)).toBe(true);
    expect(shownStats(s)).toMatchObject({ views: 1118, reach: 939, likes: 72, comments: 0, shares: 1, saves: 1, avg_watch_ms: 27_094 });
    expect(s.views).toBe(45);
  });
  it("changes nothing for a post without an ad, even though the people are counted differently", () => {
    const s = stats({ views: 12, reach: 17, total_views: 12, total_viewers: 10, total_likes: 3, total_comments: 0 });
    expect(isPromoted(s)).toBe(false);
    expect(shownStats(s)).toBe(s);
  });
  it("keeps older readings and TikTok posts, which have no totals", () => expect(shownStats(stats({})).views).toBe(45));
  it("keeps a number whose total is missing", () => expect(shownStats(stats({ total_views: 900 }))).toMatchObject({ views: 900, reach: 35, likes: 3 }));
  it("works for a post that only ran as an ad", () => expect(shownStats(stats({ views: null, total_views: 500 })).views).toBe(500));
  it("knows which numbers have a total", () => expect(["views", "saves", "skip_rate"].map(countsAds)).toEqual([true, false, false]));
});
