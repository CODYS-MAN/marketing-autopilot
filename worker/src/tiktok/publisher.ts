import {
  classifyTikTokFailure,
  type MediaItem,
  TIKTOK_LIMITS,
  type TikTokPostOptions,
  tiktokChunkPlan,
  tiktokOptionIssues,
  tiktokPermalink,
  tiktokPhotoText,
  tiktokPostKind,
  tiktokVideoTitle,
  type VariantKind,
} from "@ma/core";
import type { PublishOutcome } from "../ig/publisher";
import { type TikTokApi, TikTokApiError, type TikTokPostInfo } from "./api";

/**
 * TikTok Direct Post for one variant.
 *
 *   creator info ──► check the person's settings ──► init (photo: pull from our /m/ URLs;
 *   video: upload in chunks) ──► save publish_id ──► poll status ──► PUBLISH_COMPLETE → post id
 *
 * Drafts (options.mode = "draft") use the "Upload to TikTok" endpoints instead: no settings and no
 * creator info, and the post is done here once it is in the creator's TikTok inbox.
 *
 * A saved publish_id means TikTok already has the post: a retry only polls it, so nothing is
 * posted twice. FAILED statuses that are worth retrying clear the id and start over.
 */

export interface TikTokPublishInput {
  variantId: string;
  kind: VariantKind;
  caption: string;
  hashtags: string[];
  media: MediaItem[];
  handle: string;
  token: string;
  options: TikTokPostOptions;
  /** publish_id from an earlier attempt. */
  publishId: string | null;
  /** The TikTok app passed TikTok's audit (else only "Only me" posts are allowed). */
  audited: boolean;
}

export interface TikTokPublishDeps {
  api: TikTokApi;
  /** A URL on the verified /m/ prefix TikTok can pull a photo from. */
  photoUrl(path: string): string;
  download(path: string): Promise<{ bytes: Uint8Array; mime: string }>;
  savePublishId(variantId: string, publishId: string | null): Promise<void>;
  sleep(ms: number): Promise<void>;
  pollIntervalMs?: number;
  maxPolls?: number;
}

class Stop extends Error {
  constructor(readonly outcome: PublishOutcome) {
    super("reason" in outcome ? outcome.reason : outcome.type);
  }
}

const DAY = 86_400_000;

function failureOutcome(reason: string): PublishOutcome {
  const f = classifyTikTokFailure(reason);
  switch (f.kind) {
    case "auth":
      return { type: "failed", reason: f.message, needsReauth: true };
    case "daily_cap":
      return { type: "retry", reason: f.message, delayMs: DAY };
    case "retry":
      return { type: "retry", reason: f.message, delayMs: 5 * 60_000 };
    default:
      return { type: "failed", reason: f.message };
  }
}

function photoText(input: TikTokPublishInput): { title: string; description: string } {
  const t = tiktokPhotoText(input.caption, input.hashtags);
  return { title: t.title, description: t.description.slice(0, TIKTOK_LIMITS.photoDescriptionMax) };
}

function postInfo(input: TikTokPublishInput): TikTokPostInfo {
  const o = input.options;
  const kind = tiktokPostKind(input.kind);
  const base = {
    privacy_level: o.privacy_level!,
    disable_comment: !o.allow_comment,
    brand_content_toggle: o.commercial && o.branded_content,
    brand_organic_toggle: o.commercial && o.your_brand,
    is_aigc: o.is_aigc,
  };
  if (kind === "photo") {
    return { ...base, ...photoText(input), auto_add_music: true };
  }
  return { ...base, title: tiktokVideoTitle(input.caption, input.hashtags).slice(0, TIKTOK_LIMITS.videoCaptionMax), disable_duet: !o.allow_duet, disable_stitch: !o.allow_stitch };
}

async function start(input: TikTokPublishInput, deps: TikTokPublishDeps): Promise<string> {
  const kind = tiktokPostKind(input.kind);
  const draft = input.options.mode === "draft";
  if (!draft) {
    // The guidelines: check the creator can post, with these settings, right before posting.
    const info = await deps.api.creatorInfo(input.token);
    const issues = tiktokOptionIssues(input.options, info, { kind, audited: input.audited });
    if (issues.length) throw new Stop({ type: "failed", reason: `TikTok post settings need another look: ${issues.join(" ")}` });
  }

  if (kind === "photo") {
    const photos = input.media.filter((m) => m.kind === "image");
    if (photos.length === 0 || photos.length !== input.media.length) throw new Stop({ type: "failed", reason: "A TikTok photo post needs only images." });
    if (photos.length > TIKTOK_LIMITS.photosMax) throw new Stop({ type: "failed", reason: `TikTok allows at most ${TIKTOK_LIMITS.photosMax} photos.` });
    const images = { urls: photos.map((p) => deps.photoUrl(p.path)), coverIndex: 0 };
    const { publish_id } = draft
      ? await deps.api.initPhotoDraft(input.token, photoText(input), images)
      : await deps.api.initPhoto(input.token, postInfo(input), images);
    await deps.savePublishId(input.variantId, publish_id);
    return publish_id;
  }

  const video = input.media[0];
  if (!video || video.kind !== "video") throw new Stop({ type: "failed", reason: "A TikTok video post needs a video." });
  const { bytes, mime } = await deps.download(video.path);
  const plan = tiktokChunkPlan(bytes.byteLength);
  const upload = { video_size: bytes.byteLength, chunk_size: plan.chunkSize, total_chunk_count: plan.totalChunks };
  const { publish_id, upload_url } = draft
    ? await deps.api.initVideoDraft(input.token, upload)
    : await deps.api.initVideo(input.token, postInfo(input), upload);
  for (const r of plan.ranges) {
    await deps.api.uploadChunk(upload_url, bytes.subarray(r.first, r.last + 1), { ...r, total: bytes.byteLength }, mime || "video/mp4");
  }
  // Saved only once the upload is complete, so a half-finished upload starts over.
  await deps.savePublishId(input.variantId, publish_id);
  return publish_id;
}

export async function publishToTikTok(input: TikTokPublishInput, deps: TikTokPublishDeps): Promise<PublishOutcome> {
  const maxPolls = deps.maxPolls ?? 30;
  const interval = deps.pollIntervalMs ?? 10_000;
  try {
    const publishId = input.publishId ?? (await start(input, deps));
    for (let i = 0; i < maxPolls; i++) {
      const s = await deps.api.status(input.token, publishId);
      if (s.status === "PUBLISH_COMPLETE") {
        const id = s.post_ids[0] ?? null;
        return { type: "published", mediaId: id, permalink: id ? tiktokPermalink(input.handle, tiktokPostKind(input.kind), id) : null };
      }
      if (s.status === "SEND_TO_USER_INBOX" && input.options.mode === "draft") return { type: "inbox" };
      if (s.status === "FAILED") {
        const outcome = failureOutcome(s.fail_reason ?? "unknown");
        // This post is dead on TikTok's side: a retry has to post again.
        await deps.savePublishId(input.variantId, null);
        return outcome;
      }
      if (i < maxPolls - 1) await deps.sleep(interval);
    }
    return { type: "retry", reason: "TikTok is still processing the post", delayMs: 60_000 };
  } catch (e) {
    if (e instanceof Stop) return e.outcome;
    if (e instanceof TikTokApiError) {
      // The login works, it just predates drafts: don't mark the whole account as signed out.
      if (input.options.mode === "draft" && e.code === "scope_not_authorized") {
        return { type: "failed", reason: "TikTok hasn't allowed drafts for this account yet. Open Accounts, click Reconnect and allow everything, then approve again." };
      }
      if (e.code === "rate_limit_exceeded" || e.status === 429) return { type: "retry", reason: e.message, delayMs: 60_000 };
      if (e.status >= 500 || e.code === "internal" || e.code === "upload_failed") return { type: "retry", reason: e.message };
      return failureOutcome(`${e.code}: ${e.message}`);
    }
    return { type: "retry", reason: (e as Error).message };
  }
}
