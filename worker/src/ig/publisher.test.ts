import { describe, expect, it, vi } from "vitest";
import { classifyGraphError, type ContainerStatusCode, GraphApiError, HttpIgGraph, type IgGraph } from "./graph";
import { type PublishDeps, type PublishInput, publishToInstagram } from "./publisher";

/** In-memory fake of the IG Graph API. Each container reports a queued list of status codes. */
function fakeGraph(opts: {
  quota?: [number, number];
  statuses?: Record<string, ContainerStatusCode[]>;
  defaultStatus?: ContainerStatusCode[];
  publishError?: unknown;
  createError?: unknown;
  /** One entry per createContainer call, in order: an error to throw, or null to succeed. */
  createErrorQueue?: unknown[];
  recent?: { id: string; caption?: string; permalink?: string }[];
} = {}) {
  let n = 0;
  const created: { id: string; params: Record<string, unknown> }[] = [];
  const polls: Record<string, number> = {};
  const graph: IgGraph = {
    getPublishingLimit: vi.fn(async () => ({
      quota_usage: opts.quota?.[0] ?? 0,
      quota_total: opts.quota?.[1] ?? 50,
      quota_duration_s: 86400,
    })),
    createContainer: vi.fn(async (_u, _t, params) => {
      if (opts.createError) throw opts.createError;
      const queued = opts.createErrorQueue?.shift();
      if (queued) throw queued;
      const id = `c${++n}`;
      created.push({ id, params: params as Record<string, unknown> });
      return id;
    }),
    getContainerStatus: vi.fn(async (id: string) => {
      const list = opts.statuses?.[id] ?? opts.defaultStatus ?? ["FINISHED"];
      const i = Math.min(polls[id] ?? 0, list.length - 1);
      polls[id] = (polls[id] ?? 0) + 1;
      return { status_code: list[i]!, status: list[i] === "ERROR" ? "ERROR: 2207026 unsupported format" : undefined };
    }),
    publish: vi.fn(async () => {
      if (opts.publishError) throw opts.publishError;
      return "m1";
    }),
    getMedia: vi.fn(async (id: string) => ({ id, permalink: `https://instagram.com/p/${id}` })),
    listRecentMedia: vi.fn(async () => opts.recent ?? []),
  };
  return { graph, created, polls };
}

function deps(graph: IgGraph, extra: Partial<PublishDeps> = {}) {
  const saved: (string | null)[] = [];
  const d: PublishDeps = {
    graph,
    signUrl: async (p) => `https://storage.test/signed/${p}?token=x`,
    saveContainer: async (_v, id) => {
      saved.push(id);
    },
    sleep: async () => {},
    pollIntervalMs: 1,
    maxPolls: 5,
    ...extra,
  };
  return { d, saved };
}

const base: PublishInput = {
  variantId: "v1",
  kind: "image",
  caption: "Learn faster",
  hashtags: ["study", "#focus"],
  media: [{ path: "u/b/a.jpg", mime: "image/jpeg", kind: "image" }],
  containerId: null,
  igUserId: "1784",
  token: "IGtoken",
};

describe("publishToInstagram", () => {
  it("publishes a single image: quota → container → poll → publish → permalink", async () => {
    const { graph, created } = fakeGraph({ statuses: { c1: ["IN_PROGRESS", "FINISHED"] } });
    const { d, saved } = deps(graph);
    const r = await publishToInstagram(base, d);
    expect(r).toEqual({ type: "published", mediaId: "m1", permalink: "https://instagram.com/p/m1" });
    expect(created).toHaveLength(1);
    expect(created[0]!.params).toEqual({
      image_url: "https://storage.test/signed/u/b/a.jpg?token=x",
      caption: "Learn faster\n\n#study #focus",
    });
    expect(saved).toEqual(["c1"]); // container persisted before polling
    expect(graph.getContainerStatus).toHaveBeenCalledTimes(2);
    expect(graph.publish).toHaveBeenCalledWith("1784", "IGtoken", "c1");
  });

  it("checks content_publishing_limit first and backs off when exhausted", async () => {
    const { graph } = fakeGraph({ quota: [50, 50] });
    const { d } = deps(graph);
    const r = await publishToInstagram(base, d);
    expect(r).toMatchObject({ type: "retry", delayMs: 3_600_000 });
    expect(graph.createContainer).not.toHaveBeenCalled();
  });

  it("creates a REELS container from a signed video URL", async () => {
    const { graph, created } = fakeGraph();
    const { d } = deps(graph);
    const r = await publishToInstagram(
      { ...base, kind: "reel", media: [{ path: "u/b/v.mp4", mime: "video/mp4", kind: "video" }], coverPath: "u/b/cover.jpg" },
      d,
    );
    expect(r.type).toBe("published");
    expect(created[0]!.params).toMatchObject({
      media_type: "REELS",
      video_url: "https://storage.test/signed/u/b/v.mp4?token=x",
      cover_url: "https://storage.test/signed/u/b/cover.jpg?token=x",
      share_to_feed: true,
    });
  });

  it("creates carousel children, waits for them, then the parent with children ids", async () => {
    const { graph, created } = fakeGraph({ statuses: { c2: ["IN_PROGRESS", "FINISHED"] } });
    const { d, saved } = deps(graph);
    const r = await publishToInstagram(
      {
        ...base,
        kind: "carousel",
        media: [
          { path: "u/b/1.jpg", mime: "image/jpeg", kind: "image" },
          { path: "u/b/2.mp4", mime: "video/mp4", kind: "video" },
        ],
      },
      d,
    );
    expect(r.type).toBe("published");
    expect(created.map((c) => c.params)).toEqual([
      { image_url: "https://storage.test/signed/u/b/1.jpg?token=x", is_carousel_item: true },
      { media_type: "VIDEO", video_url: "https://storage.test/signed/u/b/2.mp4?token=x", is_carousel_item: true },
      { media_type: "CAROUSEL", children: ["c1", "c2"], caption: "Learn faster\n\n#study #focus" },
    ]);
    expect(saved).toEqual(["c3"]);
    expect(graph.publish).toHaveBeenCalledWith("1784", "IGtoken", "c3");
  });

  it("retries a timed-out carousel child in place instead of restarting the whole post", async () => {
    const timeout = new GraphApiError("Instagram did not answer within 120 s (/1784/media)", 0, undefined, undefined, true);
    const { graph, created } = fakeGraph({ createErrorQueue: [null, timeout] });
    const sleep = vi.fn(async () => {});
    const { d, saved } = deps(graph, { sleep });
    const r = await publishToInstagram(
      {
        ...base,
        kind: "carousel",
        media: [
          { path: "u/b/1.jpg", mime: "image/jpeg", kind: "image" },
          { path: "u/b/2.jpg", mime: "image/jpeg", kind: "image" },
        ],
      },
      d,
    );
    expect(r.type).toBe("published");
    expect(graph.createContainer).toHaveBeenCalledTimes(4); // child 1, child 2 (timeout), child 2 again, parent
    expect(created.map((c) => c.params.image_url ?? c.params.children)).toEqual([
      "https://storage.test/signed/u/b/1.jpg?token=x",
      "https://storage.test/signed/u/b/2.jpg?token=x",
      ["c1", "c2"],
    ]);
    expect(sleep).toHaveBeenCalledWith(5_000);
    expect(saved).toEqual(["c3"]);
  });

  it("hands the attempt back as retry when a container keeps timing out", async () => {
    const timeout = () => new GraphApiError("Instagram did not answer within 120 s (/1784/media)", 0, undefined, undefined, true);
    const { graph } = fakeGraph({ createErrorQueue: [timeout(), timeout(), timeout()] });
    const r = await publishToInstagram(base, deps(graph).d);
    expect(r).toMatchObject({ type: "retry", reason: expect.stringContaining("did not answer") });
    expect(graph.createContainer).toHaveBeenCalledTimes(3);
  });

  it("rejects carousels outside 2–10 items without calling the API", async () => {
    const { graph } = fakeGraph();
    const { d } = deps(graph);
    const r = await publishToInstagram({ ...base, kind: "carousel" }, d);
    expect(r).toMatchObject({ type: "failed" });
    expect(graph.createContainer).not.toHaveBeenCalled();
  });

  it("resumes with an existing container instead of re-uploading", async () => {
    const { graph } = fakeGraph({ statuses: { c9: ["FINISHED"] } });
    const { d } = deps(graph);
    const r = await publishToInstagram({ ...base, containerId: "c9" }, d);
    expect(r.type).toBe("published");
    expect(graph.createContainer).not.toHaveBeenCalled();
    expect(graph.publish).toHaveBeenCalledWith("1784", "IGtoken", "c9");
  });

  it("returns retry (keeping the container) when processing outlasts the poll budget", async () => {
    const { graph } = fakeGraph({ defaultStatus: ["IN_PROGRESS"] });
    const { d, saved } = deps(graph, { maxPolls: 3 });
    const r = await publishToInstagram(base, d);
    expect(r).toMatchObject({ type: "retry", reason: "Media still processing" });
    expect(saved).toEqual(["c1"]); // not cleared
    expect(graph.getContainerStatus).toHaveBeenCalledTimes(3);
    expect(graph.publish).not.toHaveBeenCalled();
  });

  it("fails and clears the container when Instagram reports ERROR", async () => {
    const { graph } = fakeGraph({ defaultStatus: ["ERROR"] });
    const { d, saved } = deps(graph);
    const r = await publishToInstagram(base, d);
    expect(r).toMatchObject({ type: "failed" });
    expect((r as { reason: string }).reason).toMatch(/unsupported format/);
    expect(saved).toEqual(["c1", null]);
  });

  it("drops an EXPIRED container and asks for an immediate retry", async () => {
    const { graph } = fakeGraph({ statuses: { c5: ["EXPIRED"] } });
    const { d, saved } = deps(graph);
    const r = await publishToInstagram({ ...base, containerId: "c5" }, d);
    expect(r).toEqual({ type: "retry", reason: "Media container expired; will recreate", delayMs: 0 });
    expect(saved).toEqual([null]);
  });

  it("recovers when the container was already PUBLISHED by a crashed attempt (no double post)", async () => {
    const { graph } = fakeGraph({
      statuses: { c7: ["PUBLISHED"] },
      recent: [
        { id: "m0", caption: "other" },
        { id: "m7", caption: "Learn faster\n\n#study #focus", permalink: "https://instagram.com/p/m7" },
      ],
    });
    const { d } = deps(graph);
    const r = await publishToInstagram({ ...base, containerId: "c7" }, d);
    expect(r).toEqual({ type: "published", mediaId: "m7", permalink: "https://instagram.com/p/m7", recovered: true });
    expect(graph.publish).not.toHaveBeenCalled();
  });

  it("doesn't mistake a Reel for the carousel with the same caption when recovering", async () => {
    const caption = "Learn faster\n\n#study #focus";
    const recent = [
      { id: "reel", caption, permalink: "https://instagram.com/reel/r", media_product_type: "REELS" },
      { id: "feed", caption, permalink: "https://instagram.com/p/f", media_product_type: "FEED" },
    ];
    const recover = async (kind: "reel" | "carousel") => {
      const { graph } = fakeGraph({ statuses: { c7: ["PUBLISHED"] }, recent });
      return publishToInstagram({ ...base, kind, containerId: "c7" }, deps(graph).d);
    };
    expect(await recover("reel")).toMatchObject({ type: "published", mediaId: "reel" });
    expect(await recover("carousel")).toMatchObject({ type: "published", mediaId: "feed" });
  });

  it("maps an invalid token to failed + needsReauth", async () => {
    const { graph } = fakeGraph({ createError: new GraphApiError("Error validating access token", 400, 190) });
    const { d } = deps(graph);
    expect(await publishToInstagram(base, d)).toMatchObject({ type: "failed", needsReauth: true });
  });

  it("maps rate limits and transient errors to retry", async () => {
    const rl = fakeGraph({ publishError: new GraphApiError("Application request limit reached", 400, 4) });
    expect(await publishToInstagram(base, deps(rl.graph).d)).toMatchObject({ type: "retry", delayMs: 900_000 });
    const tr = fakeGraph({ publishError: new GraphApiError("An unexpected error has occurred", 500, 2) });
    expect(await publishToInstagram(base, deps(tr.graph).d)).toMatchObject({ type: "retry" });
    const nr = fakeGraph({ publishError: new GraphApiError("Media ID is not available", 400, 9007, 2207027) });
    expect(await publishToInstagram(base, deps(nr.graph).d)).toMatchObject({ type: "retry", delayMs: 60_000 });
  });

  it("clears the container when Instagram could not fetch our media URL", async () => {
    const { graph } = fakeGraph({ publishError: new GraphApiError("Media download has failed", 400, 9004, 2207052) });
    const { d, saved } = deps(graph);
    expect(await publishToInstagram(base, d)).toMatchObject({ type: "retry" });
    expect(saved).toEqual(["c1", null]);
  });

  it("treats unknown 4xx errors as permanent", async () => {
    const { graph } = fakeGraph({ createError: new GraphApiError("Invalid parameter", 400, 100) });
    expect(await publishToInstagram(base, deps(graph).d)).toMatchObject({ type: "failed", reason: "Invalid parameter" });
    expect(graph.createContainer).toHaveBeenCalledTimes(1); // not retried in place
  });

  it("still succeeds if the permalink lookup fails", async () => {
    const { graph } = fakeGraph();
    (graph.getMedia as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    expect(await publishToInstagram(base, deps(graph).d)).toEqual({ type: "published", mediaId: "m1", permalink: null });
  });
});

describe("classifyGraphError", () => {
  it("classifies", () => {
    expect(classifyGraphError(new GraphApiError("x", 400, 190)).kind).toBe("auth");
    expect(classifyGraphError(new GraphApiError("x", 429)).kind).toBe("rate_limit");
    expect(classifyGraphError(new GraphApiError("x", 503)).kind).toBe("transient");
    expect(classifyGraphError(new GraphApiError("x", 400, 100, undefined, true)).kind).toBe("transient");
    expect(classifyGraphError(new Error("socket hang up")).kind).toBe("transient");
    expect(classifyGraphError(new GraphApiError("x", 400, 100)).kind).toBe("permanent");
  });
});

describe("HttpIgGraph", () => {
  it("sends form-encoded POSTs and parses Graph errors", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("media_publish")) {
        return new Response(JSON.stringify({ error: { message: "Invalid token", code: 190, fbtrace_id: "abc" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: "c1" }), { status: 200 });
    };
    const g = new HttpIgGraph("v24.0", fetchImpl);
    expect(await g.createContainer("17", "tok", { image_url: "https://x/a.jpg", caption: "hi" })).toBe("c1");
    expect(calls[0]!.url).toBe("https://graph.facebook.com/v24.0/17/media");
    const body = new URLSearchParams(String(calls[0]!.init!.body));
    expect(Object.fromEntries(body)).toEqual({ image_url: "https://x/a.jpg", caption: "hi", access_token: "tok" });

    const err = await g.publish("17", "tok", "c1").catch((e) => e);
    expect(err).toBeInstanceOf(GraphApiError);
    expect(err).toMatchObject({ code: 190, httpStatus: 400, fbtraceId: "abc" });
  });

  it("turns a timeout into a transient error that says how long it waited", async () => {
    const g = new HttpIgGraph("v24.0", async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const err = await g.createContainer("17", "tok", { image_url: "https://x/a.jpg" }).catch((e) => e);
    expect(err).toBeInstanceOf(GraphApiError);
    expect(err).toMatchObject({ httpStatus: 0, isTransient: true, message: "Instagram did not answer within 120 s (/17/media)" });
  });

  it("reads content_publishing_limit", async () => {
    const g = new HttpIgGraph("v24.0", async (url) => {
      expect(url).toContain("/17/content_publishing_limit?fields=quota_usage%2Cconfig&access_token=tok");
      return new Response(JSON.stringify({ data: [{ quota_usage: 3, config: { quota_total: 50, quota_duration: 86400 } }] }));
    });
    expect(await g.getPublishingLimit("17", "tok")).toEqual({ quota_usage: 3, quota_total: 50, quota_duration_s: 86400 });
  });
});
