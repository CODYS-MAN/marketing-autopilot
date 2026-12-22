import type { TikTokCreatorInfo, TikTokPrivacy, TikTokPublishStatus } from "@ma/core";

/**
 * Minimal TikTok API client (Login Kit token refresh, Content Posting API Direct Post, Display
 * API stats). TikTok reports some errors with HTTP 200 and an error code in the body, so every
 * response's error.code is checked.
 */

// TIKTOK_API_BASE only for local tests against a fake TikTok server.
const BASE = process.env.TIKTOK_API_BASE ?? "https://open.tiktokapis.com/v2";
const TIMEOUT_MS = 60_000;

export class TikTokApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface TikTokPostInfo {
  title?: string;
  description?: string;
  privacy_level: TikTokPrivacy;
  disable_comment: boolean;
  disable_duet?: boolean;
  disable_stitch?: boolean;
  brand_content_toggle: boolean;
  brand_organic_toggle: boolean;
  is_aigc?: boolean;
  auto_add_music?: boolean;
}

/** Drafts: only photos carry text; TikTok takes no caption for a video draft. */
export type TikTokDraftText = { title: string; description: string };

export interface TikTokStatus {
  status: TikTokPublishStatus;
  fail_reason?: string;
  /** TikTok's public post id(s), as strings (they are 64-bit). */
  post_ids: string[];
}

export interface TikTokTokens {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  open_id: string;
  scope: string;
}

export interface TikTokVideoStats {
  id: string;
  view_count: number | null;
  like_count: number | null;
  comment_count: number | null;
  share_count: number | null;
}

export interface TikTokApi {
  creatorInfo(token: string): Promise<TikTokCreatorInfo>;
  initVideo(token: string, postInfo: TikTokPostInfo, upload: { video_size: number; chunk_size: number; total_chunk_count: number }): Promise<{ publish_id: string; upload_url: string }>;
  uploadChunk(uploadUrl: string, bytes: Uint8Array, range: { first: number; last: number; total: number }, mime: string): Promise<void>;
  initPhoto(token: string, postInfo: TikTokPostInfo, photos: { urls: string[]; coverIndex: number }): Promise<{ publish_id: string }>;
  /** "Upload to TikTok" (scope video.upload): lands in the creator's inbox as a draft. */
  initVideoDraft(token: string, upload: { video_size: number; chunk_size: number; total_chunk_count: number }): Promise<{ publish_id: string; upload_url: string }>;
  initPhotoDraft(token: string, text: TikTokDraftText, photos: { urls: string[]; coverIndex: number }): Promise<{ publish_id: string }>;
  status(token: string, publishId: string): Promise<TikTokStatus>;
  refresh(refreshToken: string): Promise<TikTokTokens>;
  queryVideos(token: string, ids: string[]): Promise<TikTokVideoStats[]>;
  followerCount(token: string): Promise<number | null>;
}

/** 64-bit ids lose precision as JSON numbers: quote the post-id array before parsing. */
export function parseTikTokJson(text: string): Record<string, unknown> {
  const quoted = text.replace(/("publicaly_available_post_id"\s*:\s*\[)([^\]]*)\]/g, (_m, head: string, body: string) =>
    `${head}${body.replace(/(\d+)/g, '"$1"')}]`,
  );
  return JSON.parse(quoted || "{}") as Record<string, unknown>;
}

async function call<T>(path: string, init: RequestInit & { token?: string; form?: Record<string, string> }): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  let body = init.body;
  if (init.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  } else if (body) headers["Content-Type"] = "application/json; charset=UTF-8";
  const res = await fetch(`${BASE}${path}`, { method: init.method ?? "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = parseTikTokJson(text);
  } catch {
    throw new TikTokApiError(`TikTok ${path}: HTTP ${res.status} ${text.slice(0, 200)}`, res.status >= 500 ? "internal" : "bad_response", res.status);
  }
  const err = (json.error ?? {}) as { code?: string; message?: string };
  // OAuth endpoints report errors as { error: "invalid_grant", error_description }.
  if (typeof json.error === "string") {
    throw new TikTokApiError(`TikTok ${path}: ${json.error_description ?? json.error}`, json.error, res.status);
  }
  if (!res.ok || (err.code && err.code !== "ok")) {
    throw new TikTokApiError(`TikTok ${path}: ${err.message || err.code || `HTTP ${res.status}`}`, err.code ?? (res.status === 429 ? "rate_limit_exceeded" : "http_error"), res.status);
  }
  return (json.data ?? json) as T;
}

export function httpTikTokApi(cfg: { clientKey: string; clientSecret: string }): TikTokApi {
  return {
    async creatorInfo(token) {
      return call<TikTokCreatorInfo>("/post/publish/creator_info/query/", { token, body: "{}" });
    },
    async initVideo(token, post_info, upload) {
      return call("/post/publish/video/init/", {
        token,
        body: JSON.stringify({ post_info, source_info: { source: "FILE_UPLOAD", ...upload } }),
      });
    },
    async uploadChunk(uploadUrl, bytes, range, mime) {
      const res = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": mime, "Content-Range": `bytes ${range.first}-${range.last}/${range.total}` },
        body: new Blob([new Uint8Array(bytes)]),
        signal: AbortSignal.timeout(5 * 60_000),
      });
      if (res.status !== 201 && res.status !== 206) {
        throw new TikTokApiError(`TikTok upload: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`, res.status >= 500 ? "internal" : "upload_failed", res.status);
      }
    },
    async initPhoto(token, post_info, photos) {
      return call("/post/publish/content/init/", {
        token,
        body: JSON.stringify({
          media_type: "PHOTO",
          post_mode: "DIRECT_POST",
          post_info,
          source_info: { source: "PULL_FROM_URL", photo_images: photos.urls, photo_cover_index: photos.coverIndex },
        }),
      });
    },
    async initVideoDraft(token, upload) {
      return call("/post/publish/inbox/video/init/", { token, body: JSON.stringify({ source_info: { source: "FILE_UPLOAD", ...upload } }) });
    },
    async initPhotoDraft(token, post_info, photos) {
      return call("/post/publish/content/init/", {
        token,
        body: JSON.stringify({
          media_type: "PHOTO",
          post_mode: "MEDIA_UPLOAD",
          post_info,
          source_info: { source: "PULL_FROM_URL", photo_images: photos.urls, photo_cover_index: photos.coverIndex },
        }),
      });
    },
    async status(token, publishId) {
      const d = await call<{ status: TikTokPublishStatus; fail_reason?: string; publicaly_available_post_id?: (string | number)[] }>("/post/publish/status/fetch/", {
        token,
        body: JSON.stringify({ publish_id: publishId }),
      });
      return { status: d.status, fail_reason: d.fail_reason, post_ids: (d.publicaly_available_post_id ?? []).map(String) };
    },
    async refresh(refreshToken) {
      return call<TikTokTokens>("/oauth/token/", {
        form: { client_key: cfg.clientKey, client_secret: cfg.clientSecret, grant_type: "refresh_token", refresh_token: refreshToken },
      });
    },
    async queryVideos(token, ids) {
      const fields = "id,view_count,like_count,comment_count,share_count";
      const d = await call<{ videos?: TikTokVideoStats[] }>(`/video/query/?fields=${fields}`, { token, body: JSON.stringify({ filters: { video_ids: ids } }) });
      return (d.videos ?? []).map((v) => ({ ...v, id: String(v.id) }));
    },
    async followerCount(token) {
      const d = await call<{ user?: { follower_count?: number } }>("/user/info/?fields=follower_count", { method: "GET", token });
      return d.user?.follower_count ?? null;
    },
  };
}
