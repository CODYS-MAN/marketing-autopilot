/**
 * Minimal Instagram Graph API client for "Instagram API with Unified login": the
 * Business Integration System User token is used on graph.facebook.com with the
 * Instagram account ID. Only what the P1 publisher needs.
 */
import type { AccountInsights, AccountViews, Demographics, StatShare, VariantKind } from "@ma/core";
import { log } from "../log";

/** Ordinary Graph calls. */
const DEFAULT_TIMEOUT_MS = 60_000;
/**
 * Creating a container makes Instagram download the media from our signed URL before it answers,
 * which can take well over a minute when Instagram is slow.
 */
const CREATE_CONTAINER_TIMEOUT_MS = 120_000;
/** Calls slower than this are logged, to show where publishing time goes. */
const SLOW_CALL_MS = 20_000;

export type ContainerStatusCode = "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED";

export interface CreateContainerParams {
  media_type?: "REELS" | "CAROUSEL" | "VIDEO" | "IMAGE" | "STORIES";
  image_url?: string;
  video_url?: string;
  cover_url?: string;
  caption?: string;
  is_carousel_item?: boolean;
  children?: string[];
  share_to_feed?: boolean;
}

export interface PublishingLimit {
  quota_usage: number;
  quota_total: number;
  quota_duration_s: number;
}

export interface IgGraph {
  getPublishingLimit(userId: string, token: string): Promise<PublishingLimit>;
  createContainer(userId: string, token: string, params: CreateContainerParams): Promise<string>;
  getContainerStatus(containerId: string, token: string): Promise<{ status_code: ContainerStatusCode; status?: string }>;
  publish(userId: string, token: string, creationId: string): Promise<string>;
  getMedia(mediaId: string, token: string): Promise<{ id: string; permalink?: string }>;
  listRecentMedia(userId: string, token: string, limit: number): Promise<RecentMedia[]>;
}

export interface RecentMedia {
  id: string;
  caption?: string;
  permalink?: string;
  timestamp?: string;
  /** "FEED" or "REELS" (also "STORY", "AD"). */
  media_product_type?: string;
}

/** A post's numbers. null = Instagram didn't return it. */
export interface MediaStats {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  total_interactions: number | null;
  /** Reels only: average watch time in ms, and the skip rate in percent. */
  avg_watch_ms: number | null;
  skip_rate: number | null;
  /** With ads (and Facebook); everything above is without. */
  total_views: number | null;
  total_viewers: number | null;
  total_likes: number | null;
  total_comments: number | null;
  /** Why the insights (views, reach, shares, saves) are missing, e.g. a missing permission. */
  insightsError?: string;
}

/** Reading post stats (the Stats page). */
export interface IgStats {
  getMediaStats(mediaId: string, token: string, kind?: VariantKind): Promise<MediaStats>;
}

/** Reading an account's audience (the Stats page). */
export interface IgAccountInsights {
  getAccountInsights(userId: string, token: string, now?: Date): Promise<AccountInsights>;
}

/** Days of account views to read. Instagram allows at most 30 per request. */
const VIEW_WINDOWS = [7, 30];

type BreakdownResult = {
  data?: {
    total_value?: {
      value?: number;
      breakdowns?: { dimension_keys?: string[]; results?: { dimension_values: string[]; value: number }[] }[];
    };
  }[];
};

/** Insights metric → MediaStats field. Feed posts, carousels and reels all support these. */
const INSIGHT_METRICS = {
  views: "views",
  reach: "reach",
  likes: "likes",
  comments: "comments",
  shares: "shares",
  saved: "saves",
  total_interactions: "total_interactions",
} as const satisfies Record<string, keyof Omit<MediaStats, "insightsError">>;

/**
 * Totals with ads: the metrics above leave out what a promotion brought. Only with Facebook Login
 * (https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights/, read 2027-01-02).
 */
const TOTAL_METRICS = {
  total_views: "total_views",
  total_viewers: "total_viewers",
  total_likes: "total_likes",
  total_comments: "total_comments",
} as const satisfies Record<string, keyof Omit<MediaStats, "insightsError">>;

/** Only for reels: Instagram refuses the whole request when one of these is asked of another post. */
const REEL_METRICS = {
  ig_reels_avg_watch_time: "avg_watch_ms",
  reels_skip_rate: "skip_rate",
} as const satisfies Record<string, keyof Omit<MediaStats, "insightsError">>;

export class GraphApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code?: number,
    readonly subcode?: number,
    readonly isTransient?: boolean,
    readonly fbtraceId?: string,
  ) {
    super(message);
    this.name = "GraphApiError";
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpIgGraph implements IgGraph, IgStats, IgAccountInsights {
  private readonly base: string;
  constructor(
    version: string,
    private readonly fetchImpl: FetchLike = fetch,
    host = "https://graph.facebook.com",
  ) {
    this.base = `${host}/${version}`;
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    token: string,
    params: Record<string, string> = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    const url = new URL(path.startsWith("http") ? path : `${this.base}${path}`);
    let body: URLSearchParams | undefined;
    if (method === "GET") {
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      url.searchParams.set("access_token", token);
    } else {
      body = new URLSearchParams({ ...params, access_token: token });
    }
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        body,
        headers: body ? { "content-type": "application/x-www-form-urlencoded" } : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // Network error / timeout → transient
      const err = e as Error;
      const message =
        err.name === "TimeoutError"
          ? `Instagram did not answer within ${Math.round(timeoutMs / 1000)} s (${path})`
          : `Network error calling ${path}: ${err.message}`;
      log.warn("graph call failed", { method, path, ms: Date.now() - started, error: message });
      throw new GraphApiError(message, 0, undefined, undefined, true);
    }
    const ms = Date.now() - started;
    if (ms > SLOW_CALL_MS) log.warn("slow graph call", { method, path, ms, status: res.status });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 500) };
    }
    if (!res.ok || (json as { error?: unknown }).error) {
      const err = (json as { error?: Record<string, unknown> }).error ?? {};
      throw new GraphApiError(
        String(err.error_user_msg ?? err.message ?? `HTTP ${res.status}`),
        res.status,
        typeof err.code === "number" ? err.code : undefined,
        typeof err.error_subcode === "number" ? err.error_subcode : undefined,
        err.is_transient === true,
        typeof err.fbtrace_id === "string" ? err.fbtrace_id : undefined,
      );
    }
    return json as T;
  }

  async getPublishingLimit(userId: string, token: string): Promise<PublishingLimit> {
    const r = await this.request<{ data?: { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }[] }>(
      "GET",
      `/${userId}/content_publishing_limit`,
      token,
      { fields: "quota_usage,config" },
    );
    const d = r.data?.[0];
    return {
      quota_usage: d?.quota_usage ?? 0,
      quota_total: d?.config?.quota_total ?? 50,
      quota_duration_s: d?.config?.quota_duration ?? 86400,
    };
  }

  async createContainer(userId: string, token: string, p: CreateContainerParams): Promise<string> {
    const params: Record<string, string> = {};
    if (p.media_type) params.media_type = p.media_type;
    if (p.image_url) params.image_url = p.image_url;
    if (p.video_url) params.video_url = p.video_url;
    if (p.cover_url) params.cover_url = p.cover_url;
    if (p.caption !== undefined) params.caption = p.caption;
    if (p.is_carousel_item) params.is_carousel_item = "true";
    if (p.children) params.children = p.children.join(",");
    if (p.share_to_feed !== undefined) params.share_to_feed = String(p.share_to_feed);
    const r = await this.request<{ id: string }>("POST", `/${userId}/media`, token, params, CREATE_CONTAINER_TIMEOUT_MS);
    return r.id;
  }

  async getContainerStatus(containerId: string, token: string) {
    return this.request<{ status_code: ContainerStatusCode; status?: string }>("GET", `/${containerId}`, token, {
      fields: "status_code,status",
    });
  }

  async publish(userId: string, token: string, creationId: string): Promise<string> {
    const r = await this.request<{ id: string }>("POST", `/${userId}/media_publish`, token, { creation_id: creationId });
    return r.id;
  }

  async getMedia(mediaId: string, token: string) {
    return this.request<{ id: string; permalink?: string }>("GET", `/${mediaId}`, token, { fields: "id,permalink" });
  }

  /**
   * Likes and comments come with basic access; views, reach, shares and saves are insights and need
   * the instagram_manage_insights permission. Without it the post still gets its likes and comments.
   */
  async getMediaStats(mediaId: string, token: string, kind?: VariantKind): Promise<MediaStats> {
    const basic = await this.request<{ like_count?: number; comments_count?: number }>("GET", `/${mediaId}`, token, {
      fields: "like_count,comments_count",
    });
    const stats: MediaStats = {
      views: null,
      reach: null,
      likes: basic.like_count ?? null,
      comments: basic.comments_count ?? null,
      shares: null,
      saves: null,
      total_interactions: null,
      avg_watch_ms: null,
      skip_rate: null,
      total_views: null,
      total_viewers: null,
      total_likes: null,
      total_comments: null,
    };
    const read = async (metrics: Record<string, keyof Omit<MediaStats, "insightsError">>): Promise<string | null> => {
      try {
        const r = await this.request<{ data?: { name: string; values?: { value?: number }[]; total_value?: { value?: number } }[] }>(
          "GET",
          `/${mediaId}/insights`,
          token,
          { metric: Object.keys(metrics).join(",") },
        );
        for (const d of r.data ?? []) {
          const field = metrics[d.name];
          const value = d.total_value?.value ?? d.values?.[0]?.value;
          if (field && typeof value === "number") stats[field] = value;
        }
        return null;
      } catch (e) {
        // Network trouble or rate limits: let the caller retry. Anything else (no permission, a
        // metric this post doesn't have): keep what we have.
        const failure = classifyGraphError(e).kind;
        if (failure === "transient" || failure === "rate_limit" || failure === "auth") throw e;
        return (e as Error).message;
      }
    };
    // In one request, so that both sets are from the same moment. Where the totals are refused, the rest still counts.
    const all = await read({ ...INSIGHT_METRICS, ...TOTAL_METRICS });
    const error = all && (await read(INSIGHT_METRICS));
    if (error) stats.insightsError = error;
    else if (kind === "reel") {
      const reelError = await read(REEL_METRICS);
      if (reelError) log.warn("reel insights unavailable", { media: mediaId, error: reelError });
      if (stats.avg_watch_ms !== null) stats.avg_watch_ms = Math.round(stats.avg_watch_ms);
    }
    return stats;
  }

  /**
   * The account's followers, its views by follower/non-follower and format, and where the people it
   * reached, engaged people and followers are. A part Instagram refuses is left out (null or no window); network
   * trouble, rate limits and token problems throw.
   */
  async getAccountInsights(userId: string, token: string, now: Date = new Date()): Promise<AccountInsights> {
    const optional = async <T>(what: string, call: () => Promise<T>): Promise<T | null> => {
      try {
        return await call();
      } catch (e) {
        const kind = classifyGraphError(e).kind;
        if (kind === "transient" || kind === "rate_limit" || kind === "auth") throw e;
        log.warn("account insights unavailable", { what, error: (e as Error).message });
        return null;
      }
    };
    const insights = (params: Record<string, string>) =>
      this.request<BreakdownResult>("GET", `/${userId}/insights`, token, { metric_type: "total_value", ...params });

    const profile = await this.request<{ followers_count?: number }>("GET", `/${userId}`, token, { fields: "followers_count" });

    const until = Math.floor(now.getTime() / 1000);
    const views: AccountViews[] = [];
    for (const days of VIEW_WINDOWS) {
      const r = await optional(`views ${days} days`, () =>
        insights({
          metric: "views",
          period: "day",
          breakdown: "follow_type,media_product_type",
          since: String(until - days * 86_400),
          until: String(until),
        }),
      );
      if (!r) continue;
      const total = r.data?.[0]?.total_value;
      const b = total?.breakdowns?.[0];
      const follow = b?.dimension_keys?.indexOf("follow_type") ?? -1;
      const format = b?.dimension_keys?.indexOf("media_product_type") ?? -1;
      views.push({
        days,
        total: total?.value ?? 0,
        rows: (b?.results ?? []).map((x) => ({
          follow: x.dimension_values[follow] ?? "UNKNOWN",
          format: x.dimension_values[format] ?? "UNKNOWN",
          value: x.value,
        })),
      });
    }

    const demographics = async (metric: string): Promise<Demographics> => {
      const by = (breakdown: "country" | "city") =>
        optional<StatShare[]>(`${metric} ${breakdown}`, async () => {
          const r = await insights({ metric, period: "lifetime", timeframe: "this_month", breakdown });
          return (r.data?.[0]?.total_value?.breakdowns?.[0]?.results ?? [])
            .map((x) => ({ key: x.dimension_values[0] ?? "", value: x.value }))
            .filter((x) => x.key)
            .sort((a, b) => b.value - a.value);
        });
      return { country: await by("country"), city: await by("city") };
    };
    return {
      followers: profile.followers_count ?? null,
      views,
      audience: {
        // Not in Meta's current documentation, but the API accepts it (checked 2026-12-02 on v27.0).
        reached: await demographics("reached_audience_demographics"),
        engaged: await demographics("engaged_audience_demographics"),
        followers: await demographics("follower_demographics"),
      },
    };
  }

  async listRecentMedia(userId: string, token: string, limit: number) {
    const r = await this.request<{ data: RecentMedia[] }>(
      "GET",
      `/${userId}/media`,
      token,
      { fields: "id,caption,permalink,timestamp,media_product_type", limit: String(limit) },
    );
    return r.data ?? [];
  }
}

export type ErrorClass =
  | { kind: "auth" } // token invalid/expired → reconnect account
  | { kind: "rate_limit" } // back off for a while
  | { kind: "media_fetch" } // IG could not fetch our URL → rebuild container with fresh signed URL
  | { kind: "not_ready" } // container not finished yet
  | { kind: "transient" }
  | { kind: "permanent" };

/** Classify Graph API errors into retry strategies. */
export function classifyGraphError(e: unknown): ErrorClass {
  if (!(e instanceof GraphApiError)) return { kind: "transient" };
  const { code, subcode, httpStatus } = e;
  if (code === 190 || httpStatus === 401 || subcode === 463 || subcode === 460) return { kind: "auth" };
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80002 || httpStatus === 429 || subcode === 2207042)
    return { kind: "rate_limit" };
  if (code === 9007 || subcode === 2207027) return { kind: "not_ready" };
  if (code === 9004 || subcode === 2207052 || subcode === 2207003) return { kind: "media_fetch" };
  if (e.isTransient || code === 1 || code === 2 || httpStatus === 0 || httpStatus >= 500) return { kind: "transient" };
  return { kind: "permanent" };
}
