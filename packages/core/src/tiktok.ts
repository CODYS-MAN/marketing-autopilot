import { z } from "zod";
import { composeCaption, normalizeHashtags } from "./caption";
import type { VariantKind } from "./types";

/**
 * TikTok Content Posting API (Direct Post) rules shared by the dashboard and the worker.
 * TikTok's Content Sharing Guidelines require a person to choose the privacy level (no default),
 * the interaction settings and any commercial-content disclosure for every post, and to see the
 * consent line before posting; `tiktokOptionIssues` enforces that before a variant is approved
 * and again before it is published.
 */

export const TIKTOK_LIMITS = {
  /** Video caption ("title"), in UTF-16 code units. */
  videoCaptionMax: 2200,
  /** Photo posts have a short title (the caption's first line) and a description. */
  photoTitleMax: 90,
  photoDescriptionMax: 4000,
  photosMax: 35,
  hashtagsMax: 30,
} as const;

export const TIKTOK_PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
export type TikTokPrivacy = (typeof TIKTOK_PRIVACY_LEVELS)[number];

export const TIKTOK_PRIVACY_LABELS: Record<TikTokPrivacy, string> = {
  PUBLIC_TO_EVERYONE: "Everyone",
  MUTUAL_FOLLOW_FRIENDS: "Friends",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

/** What /v2/post/publish/creator_info/query/ returns. */
export interface TikTokCreatorInfo {
  creator_username: string;
  creator_nickname: string;
  creator_avatar_url?: string;
  privacy_level_options: TikTokPrivacy[];
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  max_video_post_duration_sec: number;
}

/**
 * How a post reaches TikTok: `direct` = published by the API (Direct Post); `draft` = uploaded to
 * the creator's TikTok inbox, where a person picks the settings and posts it in the TikTok app.
 */
export const TIKTOK_MODES = ["direct", "draft"] as const;
export type TikTokMode = (typeof TIKTOK_MODES)[number];

/** The settings a person picks for one TikTok post (stored in variants.platform_options). */
export const TikTokPostOptionsSchema = z.object({
  mode: z.enum(TIKTOK_MODES),
  privacy_level: z.enum(TIKTOK_PRIVACY_LEVELS).nullable(),
  allow_comment: z.boolean(),
  allow_duet: z.boolean(),
  allow_stitch: z.boolean(),
  /** "Disclose commercial content" toggle. */
  commercial: z.boolean(),
  /** Promoting your own business ("Promotional content" label). */
  your_brand: z.boolean(),
  /** Promoting someone else's business ("Paid partnership" label). */
  branded_content: z.boolean(),
  is_aigc: z.boolean(),
  /** The person saw and accepted the consent declaration. */
  consent: z.boolean(),
});
export type TikTokPostOptions = z.infer<typeof TikTokPostOptionsSchema>;

/** Guidelines: nothing pre-selected. */
export const EMPTY_TIKTOK_OPTIONS: TikTokPostOptions = {
  mode: "direct",
  privacy_level: null,
  allow_comment: false,
  allow_duet: false,
  allow_stitch: false,
  commercial: false,
  your_brand: false,
  branded_content: false,
  is_aigc: false,
  consent: false,
};

export function parseTikTokOptions(v: unknown): TikTokPostOptions {
  const r = TikTokPostOptionsSchema.safeParse({ ...EMPTY_TIKTOK_OPTIONS, ...(v && typeof v === "object" ? v : {}) });
  return r.success ? r.data : EMPTY_TIKTOK_OPTIONS;
}

export type TikTokPostKind = "photo" | "video";

export function tiktokPostKind(kind: VariantKind): TikTokPostKind {
  return kind === "reel" ? "video" : "photo";
}

/** The consent line shown next to the Post/Approve button (wording from TikTok's guidelines). */
export function tiktokConsentText(o: Pick<TikTokPostOptions, "commercial" | "branded_content">): { text: string; brandedPolicy: boolean } {
  const branded = o.commercial && o.branded_content;
  return {
    text: branded
      ? "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."
      : "By posting, you agree to TikTok's Music Usage Confirmation.",
    brandedPolicy: branded,
  };
}

export const TIKTOK_MUSIC_USAGE_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
export const TIKTOK_BRANDED_CONTENT_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";

/**
 * Why these settings can't be posted (empty = fine). `audited` = the TikTok app passed TikTok's
 * audit; until then TikTok only accepts private ("Only me") posts. Drafts have no settings here:
 * the person chooses them in the TikTok app.
 */
export function tiktokOptionIssues(
  o: TikTokPostOptions,
  info: Pick<TikTokCreatorInfo, "privacy_level_options" | "comment_disabled" | "duet_disabled" | "stitch_disabled"> | null,
  ctx: { kind: TikTokPostKind; audited: boolean },
): string[] {
  if (o.mode === "draft") return [];
  const issues: string[] = [];
  if (!o.privacy_level) issues.push("Choose who can see this TikTok post.");
  else {
    if (info && !info.privacy_level_options.includes(o.privacy_level)) {
      issues.push(`"${TIKTOK_PRIVACY_LABELS[o.privacy_level]}" isn't available for this TikTok account right now; choose again.`);
    }
    if (!ctx.audited && o.privacy_level !== "SELF_ONLY") issues.push('Until the TikTok app passes TikTok\'s audit, posts can only be "Only me".');
  }
  if (o.commercial && !o.your_brand && !o.branded_content) {
    issues.push('With "Disclose commercial content" on, choose "Your brand", "Branded content", or both.');
  }
  if (o.commercial && o.branded_content && o.privacy_level === "SELF_ONLY") {
    issues.push('Branded content can\'t be private: choose who can see it, or turn off "Branded content".');
  }
  if (info?.comment_disabled && o.allow_comment) issues.push("Comments are turned off on this TikTok account.");
  if (ctx.kind === "video") {
    if (info?.duet_disabled && o.allow_duet) issues.push("Duets are turned off on this TikTok account.");
    if (info?.stitch_disabled && o.allow_stitch) issues.push("Stitches are turned off on this TikTok account.");
  }
  if (!o.consent) issues.push("Confirm the TikTok consent declaration.");
  return issues;
}

/** Photo post text: the caption's first line is the title (≤ 90), the rest plus hashtags the description. */
export function tiktokPhotoText(caption: string, hashtags: string[]): { title: string; description: string } {
  const lines = caption.trim().split(/\r?\n/);
  const first = (lines.shift() ?? "").trim();
  const title = first.length <= TIKTOK_LIMITS.photoTitleMax ? first : `${first.slice(0, TIKTOK_LIMITS.photoTitleMax - 1).replace(/\s+\S*$/, "")}…`;
  const rest = (first.length <= TIKTOK_LIMITS.photoTitleMax ? lines.join("\n") : caption).trim();
  return { title, description: composeCaption(rest, normalizeHashtags(hashtags)) };
}

/** Video caption: the whole caption with its hashtags. */
export function tiktokVideoTitle(caption: string, hashtags: string[]): string {
  return composeCaption(caption, hashtags);
}

export function tiktokPermalink(handle: string, kind: TikTokPostKind, postId: string): string {
  return `https://www.tiktok.com/@${handle.replace(/^@/, "")}/${kind === "photo" ? "photo" : "video"}/${postId}`;
}

// ---------------------------------------------------------------------------------------------
// Video upload (FILE_UPLOAD in chunks)
// ---------------------------------------------------------------------------------------------

const MB = 1024 * 1024;
/** TikTok: a file up to 64 MB may go in one request; bigger files go in 5–64 MB chunks, and the last chunk takes the remainder. */
export const TIKTOK_SINGLE_UPLOAD_MAX = 64 * MB;
export const TIKTOK_CHUNK_SIZE = 10 * MB;

export interface ChunkPlan {
  chunkSize: number;
  totalChunks: number;
  /** Inclusive byte ranges, for Content-Range: bytes FIRST-LAST/TOTAL. */
  ranges: { first: number; last: number }[];
}

export function tiktokChunkPlan(size: number): ChunkPlan {
  if (size <= 0) throw new Error("Empty video file");
  if (size <= TIKTOK_SINGLE_UPLOAD_MAX) return { chunkSize: size, totalChunks: 1, ranges: [{ first: 0, last: size - 1 }] };
  const totalChunks = Math.floor(size / TIKTOK_CHUNK_SIZE);
  const ranges = Array.from({ length: totalChunks }, (_, i) => ({
    first: i * TIKTOK_CHUNK_SIZE,
    last: i === totalChunks - 1 ? size - 1 : (i + 1) * TIKTOK_CHUNK_SIZE - 1,
  }));
  return { chunkSize: TIKTOK_CHUNK_SIZE, totalChunks, ranges };
}

// ---------------------------------------------------------------------------------------------
// Publish status
// ---------------------------------------------------------------------------------------------

export type TikTokPublishStatus = "PROCESSING_UPLOAD" | "PROCESSING_DOWNLOAD" | "SEND_TO_USER_INBOX" | "PUBLISH_COMPLETE" | "FAILED";

export type TikTokFailure = { kind: "auth" | "daily_cap" | "media" | "spam" | "retry" | "permanent"; message: string };

/** What a fail_reason (or error code) means for the variant. */
export function classifyTikTokFailure(reason: string): TikTokFailure {
  const r = reason.toLowerCase();
  if (["auth_removed", "access_token_invalid", "scope_not_authorized", "token_expired"].some((x) => r.includes(x))) {
    return { kind: "auth", message: "TikTok access was removed or expired; reconnect the TikTok account." };
  }
  if (r.includes("spam_risk_too_many_posts")) return { kind: "daily_cap", message: "TikTok's daily posting limit for this account is reached; trying again tomorrow." };
  if (r.includes("spam_risk_too_many_pending_share")) {
    return { kind: "daily_cap", message: "The TikTok inbox already has 5 unposted drafts from the last 24 hours. Post or delete some; trying again tomorrow." };
  }
  if (r.includes("spam_risk") || r.includes("banned")) return { kind: "spam", message: `TikTok refused the post as spam risk (${reason}).` };
  if (["duration_check_failed", "file_format_check_failed", "frame_rate_check_failed", "picture_size_check_failed"].some((x) => r.includes(x))) {
    return { kind: "media", message: `TikTok rejected the media (${reason}).` };
  }
  if (["photo_pull_failed", "video_pull_failed", "internal", "rate_limit_exceeded", "reached_active_user_cap"].some((x) => r.includes(x))) {
    return { kind: "retry", message: `TikTok couldn't finish the post (${reason}); retrying.` };
  }
  if (r.includes("unaudited_client_can_only_post_to_private_accounts")) {
    return { kind: "permanent", message: "TikTok only accepts posts from private accounts until the app passes TikTok's audit. Make the TikTok account private, or finish the audit." };
  }
  return { kind: "permanent", message: `TikTok refused the post (${reason}).` };
}

// ---------------------------------------------------------------------------------------------
// Drafts waiting in the TikTok inbox
// ---------------------------------------------------------------------------------------------

/** The draft is in the creator's TikTok inbox and nobody has posted it yet, as far as we know. */
export function isInTikTokInbox(v: { status: string; draft_sent_at: string | null }): boolean {
  return v.status === "publishing" && v.draft_sent_at !== null;
}

/**
 * When to ask TikTok about a sent draft again: often at first, then rarely; null = stop asking
 * (after 7 days). The person can still mark it as posted.
 */
export function nextDraftCheck(sentAt: Date, now: Date): Date | null {
  const MIN = 60_000;
  const age = now.getTime() - sentAt.getTime();
  if (age > 7 * 24 * 60 * MIN) return null;
  const wait = age < 60 * MIN ? 5 * MIN : age < 24 * 60 * MIN ? 30 * MIN : 6 * 60 * MIN;
  return new Date(now.getTime() + wait);
}
