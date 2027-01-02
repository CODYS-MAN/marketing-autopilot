import type { AdFormat, AdPlatform, ReachByAge } from "../ads/types";

/** Rows and JSON of the ad plans (supabase/migrations/20261230000001_ad_plans.sql). */

export interface AdPlanInput {
  /** Two-letter country the ads are for. */
  market: string;
  audience: string;
  age_min: number;
  age_max: number;
  daily_budget: number;
  currency: string;
  days: number;
  app_store_url: string | null;
  ad_account_id: string | null;
  earlier_results: string;
  notes: string;
}

/** What the money part of a plan says. A list of ads has none until some are picked. */
export type PlanMoney = Pick<AdPlanInput, "daily_budget" | "currency" | "days">;

export interface AdPlan extends Omit<AdPlanInput, keyof PlanMoney> {
  id: string;
  brand_id: string;
  /** campaigns = three campaigns, one with scripts. ads = a list of single ads, each with its script. */
  kind: "campaigns" | "ads";
  daily_budget: number | null;
  currency: string | null;
  days: number | null;
  running: "analysis" | "scripts" | "ideas" | null;
  last_error: string | null;
  analysis: PlanAnalysis | null;
  analysed_at: string | null;
  chosen: number | null;
  scripts: PlanScripts | null;
  /** Only for a list of ads. */
  ideas: AdIdea[] | null;
  /** Numbers of the ideas that go into the campaign. */
  picked: number[] | null;
  /** From the suggested audience it was started with. */
  interests: Interest[];
  /** The ad of somebody else this list makes versions of; null for an ordinary list. */
  top_ad: TopAdRef | null;
  created_at: string;
}

export const hasMoney = <T extends { [K in keyof PlanMoney]: PlanMoney[K] | null }>(p: T): p is T & PlanMoney => p.daily_budget !== null && p.currency !== null && p.days !== null;

/** The most this plan may spend. */
export const planBudget = (p: Pick<PlanMoney, "daily_budget" | "days">) => Math.round(p.daily_budget * p.days * 100) / 100;

/** All ads of one competitor that say the same thing. Everything but angle and offer is counted by code. */
export interface AdMessage {
  n: number;
  competitor_id: string;
  competitor: string;
  platform: AdPlatform;
  text: string;
  /** What happens in the first seconds, if someone filled it in. */
  hook: string;
  ads: number;
  running: number;
  first_started: string | null;
  last_started: string | null;
  /** Days its longest ad ran; null if the library doesn't say when they stopped. */
  longest_days: number | null;
  /** That ad is still running, so it may run much longer. */
  longest_so_far: boolean;
  /** Times it was started again after a break of more than 30 days. */
  relaunches: number;
  reach: number | null;
  /** Who its ads reached. Missing in analyses from before 30 December 2026. */
  people?: ReachByAge;
  countries: string[];
  formats: Partial<Record<AdFormat, number>>;
  cta: string;
  landing_url: string;
  /** Its longest-running ads. `id` is the row, `url` the public page. */
  examples: { id: string; url: string; format: AdFormat | null; started_on: string | null; days: number | null; has_hook: boolean }[];
  /** Added by Claude. */
  angle: string;
  offer: string;
}

export type Confidence = "high" | "medium" | "low";

/** A web page the research opened or found. */
export interface PlanSource {
  n: number;
  title: string;
  url: string;
}

export interface PlanVideo {
  source: number;
  what: string;
  /** As the page says it; empty if it doesn't. */
  views: string;
}

export interface PlanPattern {
  pattern: string;
  concluded: string;
  confidence: Confidence;
  messages: number[];
  sources: number[];
}

export interface PlanCampaign {
  name: string;
  audience: string;
  angle: string;
  main_message: string;
  formats: string[];
  evidence: string;
  messages: number[];
  sources: number[];
  why_us: string;
  /** Shares are whole percent and add up to 100. */
  ad_sets: { name: string; idea: string; share: number }[];
  stop_if: string;
  scale_if: string;
}

export interface PlanAnalysis {
  summary: string;
  /** What the analysis is based on, counted by code. */
  read: {
    competitors: number; ads: number; in_market: number; without_text: number; hooks: number; from: string | null; to: string | null;
    /** What people added themselves by then: ads, and openings of videos. More of it calls for a new analysis. */
    by_hand: number;
  };
  /** Confirmed competitors without a single ad in the library. */
  silent: string[];
  messages: AdMessage[];
  sources: PlanSource[];
  videos: PlanVideo[];
  patterns: PlanPattern[];
  copied: { point: string; messages: number[] }[];
  gaps: { gap: string; why: string }[];
  campaigns: PlanCampaign[];
  /** Number (from 1) of the campaign to run first. */
  first: number;
  first_reason: string;
  unchecked: string[];
}

export const CONCEPT_KINDS = {
  screen_recording: "Screen recording",
  ugc: "UGC with a real creator",
  ai: "Made with AI",
} as const;
export type ConceptKind = keyof typeof CONCEPT_KINDS;

export interface PlanScene {
  from: number;
  to: number;
  visual: string;
  voiceover: string;
  on_screen: string;
}

export interface PlanConcept {
  kind: ConceptKind;
  title: string;
  idea: string;
  hooks: { visual: string; voiceover: string; on_screen: string }[];
  seconds: number;
  /** From the end of the hook to the end of the video; the hook fills the time before. */
  scenes: PlanScene[];
  /** UGC only. */
  brief: { who: string; setting: string; shots: string[]; say_freely: string; avoid: string[] } | null;
  /** AI only: one prompt per shot, ready to paste. */
  prompts: { shot: string; prompt: string }[];
  ai_disclosure: boolean;
}

export interface PlanScripts {
  /** Number and name of the campaign they were written for. */
  campaign: number;
  campaign_name: string;
  concepts: PlanConcept[];
  carousel: { title: string; slides: { text: string; visual: string }[]; ai_disclosure: boolean };
  copy: { primary_text: string; headline: string; description: string };
  /** What a check found and Claude didn't fix. */
  issues: string[];
}

export const IDEA_KINDS = { ai: "AI video", ugc: "UGC" } as const;
export type IdeaKind = keyof typeof IDEA_KINDS;

/** How close competitors' ads come to an idea. */
export const IDEA_BASIS = {
  same: "Competitors use this idea",
  close: "Competitors use something close",
  gap: "No competitor ad behind it",
} as const;
export type IdeaBasis = keyof typeof IDEA_BASIS;

/** One ad with its script, from the list behind "Suggest ads". */
export interface AdIdea {
  /** Its number in the list. Never changes, so a pick stays what it was. */
  n: number;
  kind: IdeaKind;
  title: string;
  idea: string;
  why_us: string;
  evidence: string;
  basis: IdeaBasis;
  /** How strong the competitors' signals behind it are: counted by code, and never more than the basis allows. */
  signal: Confidence;
  /** Numbers of analysis.messages. */
  messages: number[];
  seconds: number;
  /** From second 0; the first one is the opening. */
  scenes: PlanScene[];
  brief: PlanConcept["brief"];
  prompts: PlanConcept["prompts"];
  copy: PlanScripts["copy"];
  ai_disclosure: boolean;
  /** The idea it's a variation of. */
  like: number | null;
  /** What a check found and Claude didn't fix. */
  issues: string[];
}

// ---------------------------------------------------------------------------------------------
// Audiences (supabase/migrations/20261231000001_ads_audiences.sql)
// ---------------------------------------------------------------------------------------------

/** Whom a competitor's ads speak to, going by their words. */
export interface SpeaksTo {
  competitor_id: string;
  competitor: string;
  groups: { who: string; messages: number[] }[];
}

/** Like IDEA_BASIS, for people instead of ideas. */
export const AUDIENCE_BASIS: Record<IdeaBasis, string> = {
  same: "Competitors speak to them",
  close: "Competitors speak to similar people",
  gap: "No ad we read speaks to them",
};

/** What reviewers say about themselves. */
export const USER_KINDS = { who: "Who they are", into: "What they're into", wants: "What they want", pull: "What gets in their way" } as const;
export interface UserTrait {
  n: number;
  kind: keyof typeof USER_KINDS;
  what: string;
  /** How many of the reviews read say so. */
  reviews: number;
  /** Word for word from one of them. */
  quote: string;
  country: string;
  /** YYYY-MM-DD */
  date: string;
}

/** The people who review one app. */
export interface AppUsers {
  /** null for an app somebody added by its link. */
  competitor_id: string | null;
  app: string;
  /** Reviews read, chosen for what they say about the writer: a count, never a share of all users. */
  reviews: number;
  traits: UserTrait[];
}

/** An interest that exists in Meta's list. */
export interface Interest {
  /** 64-bit, so never a number. */
  id: string;
  name: string;
  /** People worldwide, by Meta's guess. */
  low: number | null;
  high: number | null;
  /** A person decided against it. */
  off?: boolean;
}

export interface AudienceIdea {
  n: number;
  name: string;
  who: string;
  age_min: number;
  /** 65 stands for 65 and older. */
  age_max: number;
  message: string;
  why_us: string;
  evidence: string;
  basis: IdeaBasis;
  signal: Confidence;
  messages: number[];
  /** Numbers of the user traits behind it. This and interests are missing in lists from before 31 December 2026. */
  users?: number[];
  interests?: Interest[];
  /** Of the adults each competitor's ads reached, the share in these ages. */
  reached: { competitor_id: string; competitor: string; share: number }[];
  /** Name of the audience of ours it makes sharper. */
  ours: string | null;
  issues: string[];
}

export interface AudienceIdeas {
  summary: string;
  speaks_to: SpeaksTo[];
  users?: AppUsers[];
  audiences: AudienceIdea[];
  /** Why there are no interests, if there are none. */
  interests_note?: string | null;
  /** Only those somebody above points to. */
  messages: AdMessage[];
  read: { competitors: number; messages: number };
}

export interface AudienceIdeasRow {
  brand_id: string;
  running: boolean;
  result: AudienceIdeas | null;
  last_error: string | null;
  written_at: string | null;
}

// ---------------------------------------------------------------------------------------------
// Top ads for an audience (supabase/migrations/20261231000003_ads_top_ads.sql)
// ---------------------------------------------------------------------------------------------

/** any = every video ad. ai = only those of rivals whose video looks made with AI. */
export type TopKind = "any" | "ai";

/** What a few pictures of a video show. A judgement: no library says how an ad was made. */
export interface VideoLook {
  /** ai = the pictures that carry the ad are generated. partly = generated scenes next to filmed ones. */
  /** removed = Meta took the video down. */
  made: "ai" | "partly" | "no" | "unclear" | "removed";
  /** A few words, e.g. "Cartoon student in 3D". */
  style: string;
  /** What in the pictures shows how it was made. */
  signs: string;
  /** What happens, from the first second to the last. */
  video: string;
  seconds: number;
}

export interface TopAd {
  n: number;
  /** The ad with everything that says the same. Its number is that of this list. */
  message: AdMessage;
  /** What its text says, if that isn't in English. */
  english: string;
  /** What the link of the ad shows, e.g. "bepresentapp.com". */
  site: string;
  /** The version that reached the most people of these ages, on Meta's public page. */
  watch: string;
  /** People of the audience's ages it reached; null if Meta doesn't say. */
  in_ages: number | null;
  why: string;
  keep: string;
  change: string;
  /** What the app saw in the video. Only for ads made with AI: the others aren't looked at. */
  look: VideoLook | null;
}

export interface TopAds {
  /** Name of the audience: a new list of audiences reuses the numbers. */
  audience: string;
  ads: TopAd[];
  /** Different ads the search went through, and their advertisers. */
  looked: { ads: number; advertisers: number; /** Videos whose pictures were looked at, for ads made with AI. */ videos?: number; /** Videos the next search would look at. */ videos_left?: number };
  /** What was searched for. */
  words: string[];
  note: string;
}

export interface TopAdsRow {
  brand_id: string;
  audience: number;
  kind: TopKind;
  running: boolean;
  result: TopAds | null;
  last_error: string | null;
  written_at: string | null;
}

export interface TopAdRef {
  audience: number;
  kind: TopKind;
  /** TopAd.watch: finds the ad again, whatever its number is by then. */
  watch: string;
  advertiser: string;
  /** What happens in the video, told by somebody who watched it. */
  seen: string;
}
