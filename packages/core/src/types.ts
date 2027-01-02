import type { Score } from "./score";
import type { Slide } from "./playbook";
import type { JobProgress } from "./progress";
import type { PostingSlot } from "./slotting";
import type { VariantStatus } from "./status";

/** Row shapes for the P1 tables (mirror supabase/migrations). */

export interface Brand {
  id: string;
  owner_id: string;
  name: string;
  product_facts: string;
  voice: string;
  banned_claims: string[];
  cta: string;
  app_store_url: string | null;
  default_hashtags: string[];
  /** Colors, typography and rules of the visual brand kit (see brandkit.ts). */
  visual?: unknown;
  created_at: string;
  updated_at: string;
}

export interface GlossaryTermRow {
  id: string;
  owner_id: string;
  brand_id: string;
  locale: string | null;
  term: string;
  translation: string | null;
  note: string | null;
}

export type Platform = "instagram" | "tiktok";
export type AccountStatus = "connected" | "needs_reauth" | "error" | "disconnected";

export interface Account {
  id: string;
  owner_id: string;
  brand_id: string;
  platform: Platform;
  handle: string;
  remote_user_id: string;
  account_type: string | null;
  locale: string;
  timezone: string;
  slots: PostingSlot[];
  token_secret_id: string | null;
  token_expires_at: string | null;
  token_refreshed_at: string | null;
  /** TikTok: the rotating refresh token's expiry (the token itself is in Vault). */
  refresh_expires_at?: string | null;
  display_name?: string | null;
  status: AccountStatus;
  last_error: string | null;
  created_at: string;
}

export type MediaKind = "image" | "carousel" | "video";
export type BriefStatus = "generating" | "ready" | "failed";

export interface MediaItem {
  path: string;
  mime: string;
  kind: "image" | "video";
}

/** One reading of a published post's Instagram stats (null = Instagram didn't return it). */
export interface PostStats {
  variant_id: string;
  fetched_at: string;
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
  /** With ads (and Facebook); everything above is without. See post-stats.ts. */
  total_views: number | null;
  total_viewers: number | null;
  total_likes: number | null;
  total_comments: number | null;
}

/** A count of something, e.g. followers in a country ("PL") or a city. */
export interface StatShare {
  key: string;
  value: number;
}

/** [] = Instagram has too little data to show it; null = it didn't answer. */
export interface Demographics {
  country: StatShare[] | null;
  city: StatShare[] | null;
}

/** Views of an account over the last `days` days, by who watched (FOLLOWER, NON_FOLLOWER) and format (REEL, …). */
export interface AccountViews {
  days: number;
  total: number;
  rows: { follow: string; format: string; value: number }[];
}

/** One reading of an Instagram account's audience (all its content, also posts made outside the tool). */
export interface AccountInsights {
  followers: number | null;
  views: AccountViews[];
  /** reached = people who saw the content, the closest Instagram has to viewers (accounts only, not posts). */
  audience: { reached: Demographics; engaged: Demographics; followers: Demographics };
}

export interface AccountStats extends AccountInsights {
  account_id: string;
  fetched_at: string;
}

export interface Brief {
  id: string;
  owner_id: string;
  brand_id: string;
  mode: "upload" | "playbook";
  title: string;
  notes: string;
  media: MediaItem[];
  media_kind: MediaKind;
  target_account_ids: string[];
  master: { caption: string; hashtags: string[]; notes?: string } | null;
  status: BriefStatus;
  error: string | null;
  /** Set on briefs a playbook generated; the candidates of one run share candidate_group. */
  playbook_id: string | null;
  candidate_group: string | null;
  /** The pain point this candidate was written for (playbooks that take topics from audiences). */
  pain_point_id: string | null;
  /** English master slide content (playbook briefs). */
  slides: Slide[] | null;
  /** Rendered slides per locale (playbook briefs); variants of that locale post these. */
  locale_media: Record<string, MediaItem[]>;
  /** Reels: JPEG frames taken from the video at upload, in order. Claude looks at them for the caption. */
  frames: MediaItem[];
  /** Reels: the cover image (one of the frames, or an uploaded image). null = Instagram's default. */
  cover_path: string | null;
  /** Carousels: the Reel made from the slides (null = none asked for). See reel.ts. */
  reel_status: "making" | "ready" | "failed" | null;
  reel_error: string | null;
  /** The finished Reel per locale. */
  reel_media: Record<string, ReelFiles>;
  /** Other music was picked for the finished Reel and the worker is on it. */
  reel_music_changing: boolean;
  reel_music_error: string | null;
  /** The last music Claude composed for the Reel. */
  reel_score: Score | null;
  /** The videos were deleted from storage because every post using them is out. */
  videos_deleted_at: string | null;
  created_at: string;
}

/** A Reel made from a carousel: paths in the media bucket. */
export interface ReelFiles {
  video: string;
  cover: string;
  seconds: number;
  /** The music mixed in (no id: Claude composed it); none on silent Reels and on those from before there was music. */
  track?: { id: string | null; title: string } | null;
  /** How long each slide stays. Missing on Reels from before there was music. */
  stays?: number[];
}

export type VariantKind = "image" | "carousel" | "reel";

export interface Variant {
  id: string;
  owner_id: string;
  brief_id: string;
  account_id: string;
  locale: string;
  platform: Platform;
  kind: VariantKind;
  caption: string;
  hashtags: string[];
  media: MediaItem[];
  cover_path: string | null;
  status: VariantStatus;
  scheduled_at: string | null;
  remote_container_id: string | null;
  remote_id: string | null;
  permalink: string | null;
  error: string | null;
  warnings: string[];
  regen_note: string | null;
  /** TikTok: the post settings a person chose (see TikTokPostOptions). Empty for Instagram. */
  platform_options: Record<string, unknown>;
  publish_attempts: number;
  published_at: string | null;
  /** TikTok "Send as draft": when the draft reached the creator's TikTok inbox. */
  draft_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export type JobType =
  | "generate_captions"
  | "regenerate_variant"
  | "publish_variant"
  | "refresh_ig_tokens"
  | "build_template"
  | "generate_playbook_posts"
  | "run_playbooks"
  | "sync_post_stats"
  | "ugc_draft_offers"
  | "ugc_mail_sync"
  | "refresh_tiktok_tokens"
  | "blog_find_topics"
  | "blog_write_article"
  | "run_blog"
  | "make_reel"
  | "change_reel_music"
  | "ads_find_competitors"
  | "ads_look_up_competitor"
  | "ads_sync_library"
  | "ads_sync_all"
  | "ads_summarize"
  | "research_pain_points"
  | "ads_plan_analysis"
  | "ads_plan_scripts"
  | "ads_plan_ideas"
  | "ads_suggest_audiences"
  | "ads_find_top_ads"
  | "ads_draft_check"
  | "ads_draft_create";

export interface JobPayloads {
  generate_captions: { brief_id: string };
  regenerate_variant: { variant_id: string; note?: string };
  publish_variant: { variant_id: string };
  refresh_ig_tokens: Record<string, never>;
  build_template: { playbook_id: string };
  /**
   * run_key doubles as the candidate_group of the briefs this run creates. For a playbook that
   * takes its topics from audiences, the job without pain_point_id starts one job per active
   * pain point (each with its own run_key).
   */
  /** `scheduled`: started by the schedule, so pausing the playbook cancels it while it's queued. */
  generate_playbook_posts: { playbook_id: string; run_key: string; pain_point_id?: string; scheduled?: boolean };
  run_playbooks: Record<string, never>;
  /** Reads views, likes, … of recently published posts from Instagram into post_stats. */
  sync_post_stats: Record<string, never>;
  /** Writes offers for the brand's creators in status "drafting". */
  ugc_draft_offers: { brand_id: string };
  /** For every brand with a mailbox: read replies, then send approved offers and due follow-ups. */
  ugc_mail_sync: Record<string, never>;
  /** Refreshes TikTok tokens before their 180-day refresh token runs out. */
  refresh_tiktok_tokens: Record<string, never>;
  /** Researches what people search for and adds topic ideas; then_write also starts the best one. */
  blog_find_topics: { brand_id: string; then_write?: boolean };
  /** Researches, writes and checks one article in status "writing" (one step per run). */
  blog_write_article: { article_id: string };
  /** Starts the scheduled article for every blog that is due. */
  run_blog: Record<string, never>;
  /**
   * Turns a carousel brief's slides into a Reel per locale and adds them for review.
   * `requested`: a person asked for this one, so a rejected carousel is fine too.
   */
  make_reel: { brief_id: string; requested?: boolean };
  /** Puts another track under a finished Reel, or none. */
  /** `compose`: Claude writes new music, instead of a track from the brand kit. */
  change_reel_music: { brief_id: string; track_id: string | null; compose?: boolean };
  /** Researches competitors and adds them as suggestions. */
  ads_find_competitors: { brand_id: string };
  /** Finds a competitor's website, TikTok name and Facebook Page. page_only: just the Page. */
  ads_look_up_competitor: { brand_id: string; competitor_id: string; page_only?: boolean };
  /** Reads one competitor's ads from the ad library. */
  ads_sync_library: { brand_id: string; competitor_id: string };
  /** Starts ads_sync_library for every competitor, once a day. */
  ads_sync_all: Record<string, never>;
  /** Describes what a competitor's ads have in common. */
  ads_summarize: { brand_id: string; competitor_id: string };
  /** Reads App Store reviews of similar apps and suggests pain points. */
  research_pain_points: { brand_id: string };
  /** Works out what competitors' ads show and proposes three campaigns. */
  ads_plan_analysis: { brand_id: string; plan_id: string };
  /** Writes the scripts for the campaign the person chose. */
  ads_plan_scripts: { brand_id: string; plan_id: string };
  /** "Suggest ads": a list of single ads with scripts. `like` = variations of that one; `fresh` = read the ads again first. */
  ads_plan_ideas: { brand_id: string; plan_id: string; like?: number; fresh?: boolean };
  /** Suggests who our ads could be for, from what competitors' ads say and whom they reached. */
  ads_suggest_audiences: { brand_id: string };
  /** Searches the ad library for the ads worth learning from, for one suggested audience. */
  ads_find_top_ads: { brand_id: string; audience: number; kind: "any" | "ai" };
  /** Checks the ad account and builds the setup. Started by check_ad_draft() only. */
  ads_draft_check: { brand_id: string; plan_id: string };
  /** Creates the approved setup in Meta, paused. Started by approve_ad_draft() only. */
  ads_draft_create: { brand_id: string; plan_id: string };
}

export interface Job<T extends JobType = JobType> {
  id: number;
  owner_id: string | null;
  type: T;
  payload: JobPayloads[T];
  status: "queued" | "running" | "done" | "failed";
  run_at: string;
  attempts: number;
  max_attempts: number;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  dedupe_key: string | null;
  /** Set by the worker while a long job runs. */
  progress: JobProgress | null;
  created_at: string;
}

export function variantKindFor(media: MediaItem[]): VariantKind {
  if (media.length > 1) return "carousel";
  return media[0]?.kind === "video" ? "reel" : "image";
}
