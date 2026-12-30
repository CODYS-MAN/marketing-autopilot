/** Rows of the ads module's tables (supabase/migrations/20261226000001_ads_competitors.sql). */

export type AdPlatform = "meta" | "tiktok";
export type AdFormat = "image" | "video" | "text" | "carousel";
export type AdProviderId = "meta_ad_library" | "manual" | "sample";

export interface AdsSettings {
  brand_id: string;
  website: string | null;
  finding_competitors: boolean;
  last_error: string | null;
}

export interface AdsConnection {
  id: string;
  brand_id: string;
  /** meta_ads creates drafts in the person's own ad account; meta_ad_library only reads public ads. */
  kind: "meta_ad_library" | "meta_ads";
  status: "connected" | "needs_reauth";
  expires_at: string | null;
  last_error: string | null;
  rate_limited_until: string | null;
}

export interface AdsCompetitor {
  id: string;
  brand_id: string;
  name: string;
  input: string;
  reason: string;
  source: "suggested" | "added";
  status: "suggested" | "confirmed" | "removed";
  lookup: "none" | "running" | "done" | "failed";
  lookup_error: string | null;
  created_at: string;
}

export const IDENTITY_KINDS = {
  website: "Website",
  facebook_page: "Facebook Page",
  tiktok_advertiser: "TikTok advertiser",
} as const;
export type IdentityKind = keyof typeof IDENTITY_KINDS;

export interface AdsIdentity {
  id: string;
  brand_id: string;
  competitor_id: string;
  kind: IdentityKind;
  external_id: string;
  name: string;
  evidence: string;
  status: "candidate" | "confirmed" | "rejected";
  confirmed_by: string | null;
}

export interface AdTargeting {
  ages?: string[];
  gender?: string;
  locations?: { name: string; excluded: boolean }[];
  payers?: { payer: string; beneficiary: string }[];
}

/** The age groups Meta counts people in. */
export const AGE_GROUPS = ["13-17", "18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
export type AgeGroup = (typeof AGE_GROUPS)[number];
export interface AgeReach {
  men: number;
  women: number;
  unknown: number;
}
export type ReachByAge = Partial<Record<AgeGroup, AgeReach>>;

/** Views ads_competitor_reach and ads_competitor_targeting. */
export interface CompetitorReachRow extends AgeReach {
  brand_id: string;
  competitor_id: string;
  age: AgeGroup;
}
export interface CompetitorTargetingRow {
  brand_id: string;
  competitor_id: string;
  ages: string[] | null;
  gender: string | null;
  ads: number;
}

/** What an ad library knows about one ad. Empty or null = the source didn't say. */
export interface LibraryAd {
  external_id: string;
  platform: AdPlatform;
  page_id: string | null;
  page_name: string;
  bodies: string[];
  link_titles: string[];
  link_descriptions: string[];
  link_captions: string[];
  format: AdFormat | null;
  /** Where it ran: facebook, instagram, … */
  placements: string[];
  languages: string[];
  /** YYYY-MM-DD (UTC) */
  started_on: string | null;
  stops_on: string | null;
  active: boolean;
  reach_eu: number | null;
  reach_uk: number | null;
  reach_br: number | null;
  reach_by_country: Record<string, number | null>;
  /** People reached by age and gender, over all countries. Empty if the source doesn't say. */
  reach_by_age: ReachByAge;
  targeting: AdTargeting;
}

export interface LibraryAdRow extends LibraryAd {
  id: string;
  brand_id: string;
  competitor_id: string;
  provider: AdProviderId;
  cta: string;
  landing_url: string;
  /** What happens in the first seconds, filled in by a person. */
  hook: string;
  link_url: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface AdsSync {
  competitor_id: string;
  result: "ok" | "partial" | "rate_limited" | "needs_reauth" | "error";
  ads_found: number;
  note: string | null;
  retry_at: string | null;
  finished_at: string;
  last_ok_at: string | null;
}

export interface AdsCounts {
  competitor_id: string;
  ads: number;
  running: number;
  oldest_running_start: string | null;
  image: number;
  video: number;
  carousel: number;
  text: number;
  unknown: number;
  has_sample: boolean;
}

export interface AdPattern {
  point: string;
  ad_ids: string[];
}

export interface AdsSummary {
  competitor_id: string;
  angles: AdPattern[];
  offers: AdPattern[];
  ads_read: number;
  last_error: string | null;
  written_at: string | null;
}
