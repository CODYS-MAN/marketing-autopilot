import { describe, expect, it } from "vitest";
import { GraphApiError, HttpIgGraph } from "./graph";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers the basic fields call and the insights call separately. */
function graph(insights: () => Response) {
  const calls: string[] = [];
  const g = new HttpIgGraph("v27.0", async (url) => {
    calls.push(url);
    if (url.includes("/insights")) return insights();
    return json({ like_count: 4, comments_count: 2, id: "1" });
  });
  return { g, calls };
}

describe("HttpIgGraph.getMediaStats", () => {
  it("reads likes and comments, then the insights (saved → saves)", async () => {
    const { g, calls } = graph(() =>
      json({
        data: [
          { name: "views", values: [{ value: 17 }] },
          { name: "reach", values: [{ value: 3 }] },
          { name: "likes", values: [{ value: 5 }] },
          { name: "comments", values: [{ value: 2 }] },
          { name: "shares", total_value: { value: 1 } },
          { name: "saved", values: [{ value: 6 }] },
          { name: "total_interactions", values: [{ value: 14 }] },
        ],
      }),
    );
    expect(await g.getMediaStats("1", "tok")).toEqual({
      views: 17,
      reach: 3,
      likes: 5,
      comments: 2,
      shares: 1,
      saves: 6,
      total_interactions: 14,
      avg_watch_ms: null,
      skip_rate: null,
      total_views: null,
      total_viewers: null,
      total_likes: null,
      total_comments: null,
    });
    expect(calls[1]).toContain("metric=views%2Creach%2Clikes%2Ccomments%2Cshares%2Csaved%2Ctotal_interactions%2Ctotal_views");
  });

  it("keeps likes and comments when insights aren't allowed", async () => {
    const { g } = graph(() => json({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 400));
    expect(await g.getMediaStats("1", "tok")).toEqual({
      views: null,
      reach: null,
      likes: 4,
      comments: 2,
      shares: null,
      saves: null,
      total_interactions: null,
      avg_watch_ms: null,
      skip_rate: null,
      total_views: null,
      total_viewers: null,
      total_likes: null,
      total_comments: null,
      insightsError: "(#10) Application does not have permission for this action",
    });
  });

  it("reads a promoted post with and without its ad", async () => {
    const values = { views: 45, likes: 3, total_views: 1118, total_viewers: 939, total_likes: 72, total_comments: 0 };
    const { g, calls } = graph(() => json({ data: Object.entries(values).map(([name, value]) => ({ name, values: [{ value }] })) }));
    expect(await g.getMediaStats("1", "tok")).toMatchObject(values);
    expect(calls).toHaveLength(2);
  });

  it("does without the totals where Instagram refuses them", async () => {
    const g = new HttpIgGraph("v27.0", async (url) => {
      const metric = new URL(url).searchParams.get("metric");
      if (!metric) return json({ like_count: 4, comments_count: 2 });
      if (metric.includes("total_views")) return json({ error: { message: "not available", code: 100 } }, 400);
      return json({ data: [{ name: "views", values: [{ value: 145 }] }] });
    });
    const s = await g.getMediaStats("1", "tok");
    expect(s).toMatchObject({ views: 145, total_views: null });
    expect(s.insightsError).toBeUndefined();
  });

  it("asks for watch time and skip rate in a separate call, for reels only", async () => {
    const calls: string[] = [];
    const g = new HttpIgGraph("v27.0", async (url) => {
      const metric = new URL(url).searchParams.get("metric");
      if (!metric) return json({ like_count: 4, comments_count: 2 });
      calls.push(metric);
      if (metric.includes("reels"))
        return json({ data: [{ name: "ig_reels_avg_watch_time", values: [{ value: 6709 }] }, { name: "reels_skip_rate", values: [{ value: 58.3 }] }] });
      return json({ data: [{ name: "views", values: [{ value: 145 }] }] });
    });
    expect(await g.getMediaStats("1", "tok", "reel")).toMatchObject({ views: 145, avg_watch_ms: 6709, skip_rate: 58.3 });
    expect(calls).toHaveLength(2);
    expect(await g.getMediaStats("1", "tok", "carousel")).toMatchObject({ views: 145, avg_watch_ms: null, skip_rate: null });
    expect(calls).toHaveLength(3);
  });

  it("keeps a reel's other numbers when Instagram refuses the reel ones", async () => {
    const g = new HttpIgGraph("v27.0", async (url) => {
      const metric = new URL(url).searchParams.get("metric");
      if (!metric) return json({ like_count: 4, comments_count: 2 });
      if (metric.includes("reels")) return json({ error: { message: "nope", code: 100 } }, 400);
      return json({ data: [{ name: "views", values: [{ value: 145 }] }] });
    });
    const s = await g.getMediaStats("1", "tok", "reel");
    expect(s).toMatchObject({ views: 145, likes: 4, avg_watch_ms: null, skip_rate: null });
    expect(s.insightsError).toBeUndefined();
  });

  it("throws on rate limits so the job retries later", async () => {
    const { g } = graph(() => json({ error: { message: "Application request limit reached", code: 4 } }, 400));
    await expect(g.getMediaStats("1", "tok")).rejects.toBeInstanceOf(GraphApiError);
  });
});

describe("HttpIgGraph.getAccountInsights", () => {
  const now = new Date("2026-12-02T10:00:00Z");
  /** Answers by metric; `views` for both windows. */
  function account(answers: Record<string, (params: URLSearchParams) => Response>) {
    const calls: URLSearchParams[] = [];
    const g = new HttpIgGraph("v27.0", async (url) => {
      const u = new URL(url);
      if (!u.pathname.endsWith("/insights")) return json({ id: "17", followers_count: 2 });
      calls.push(u.searchParams);
      return answers[u.searchParams.get("metric")!]!(u.searchParams);
    });
    return { g, calls };
  }
  const empty = () => json({ data: [] });
  const views = () =>
    json({
      data: [
        {
          total_value: {
            value: 244,
            breakdowns: [
              {
                // The order of the keys decides what the values mean.
                dimension_keys: ["media_product_type", "follow_type"],
                results: [
                  { dimension_values: ["REEL", "NON_FOLLOWER"], value: 173 },
                  { dimension_values: ["CAROUSEL_CONTAINER", "FOLLOWER"], value: 39 },
                ],
              },
            ],
          },
        },
      ],
    });

  it("reads followers, views of the last 7 and 30 days, and empty demographics", async () => {
    const { g, calls } = account({ views, reached_audience_demographics: empty, follower_demographics: empty, engaged_audience_demographics: empty });
    const rows = [
      { follow: "NON_FOLLOWER", format: "REEL", value: 173 },
      { follow: "FOLLOWER", format: "CAROUSEL_CONTAINER", value: 39 },
    ];
    expect(await g.getAccountInsights("17", "tok", now)).toEqual({
      followers: 2,
      views: [
        { days: 7, total: 244, rows },
        { days: 30, total: 244, rows },
      ],
      audience: { reached: { country: [], city: [] }, engaged: { country: [], city: [] }, followers: { country: [], city: [] } },
    });
    // Never more than the 30 days Instagram allows.
    expect(calls.filter((c) => c.get("metric") === "views").map((c) => Number(c.get("until")) - Number(c.get("since")))).toEqual([
      7 * 86_400, 30 * 86_400,
    ]);
  });

  it("sorts countries by size, and leaves out what Instagram refuses", async () => {
    const { g } = account({
      views: () => json({ error: { message: "nope", code: 100 } }, 400),
      reached_audience_demographics: empty,
      follower_demographics: (p) =>
        p.get("breakdown") === "country"
          ? json({ data: [{ total_value: { breakdowns: [{ results: [{ dimension_values: ["PL"], value: 40 }, { dimension_values: ["UA"], value: 70 }] }] } }] })
          : empty(),
      engaged_audience_demographics: () => json({ error: { message: "nope", code: 100 } }, 400),
    });
    const r = await g.getAccountInsights("17", "tok", now);
    expect(r.views).toEqual([]);
    expect(r.audience.followers).toEqual({ country: [{ key: "UA", value: 70 }, { key: "PL", value: 40 }], city: [] });
    expect(r.audience.engaged).toEqual({ country: null, city: null });
    expect(r.audience.reached).toEqual({ country: [], city: [] });
  });

  it("throws when the token no longer works", async () => {
    const { g } = account({ views: () => json({ error: { message: "expired", code: 190 } }, 400) });
    await expect(g.getAccountInsights("17", "tok", now)).rejects.toBeInstanceOf(GraphApiError);
  });
});
