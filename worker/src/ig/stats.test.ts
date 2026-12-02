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
    });
    expect(calls[1]).toContain("metric=views%2Creach%2Clikes%2Ccomments%2Cshares%2Csaved%2Ctotal_interactions");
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
      insightsError: "(#10) Application does not have permission for this action",
    });
  });

  it("throws on rate limits so the job retries later", async () => {
    const { g } = graph(() => json({ error: { message: "Application request limit reached", code: 4 } }, 400));
    await expect(g.getMediaStats("1", "tok")).rejects.toBeInstanceOf(GraphApiError);
  });
});
