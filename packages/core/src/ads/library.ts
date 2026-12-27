import type { AdFormat, LibraryAdRow } from "./types";

const DAY_MS = 86_400_000;
const dayNumber = (d: string) => Math.floor(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / DAY_MS);

type Dated = Pick<LibraryAdRow, "started_on" | "stops_on" | "active" | "last_seen_at">;

/**
 * Days an ad has run, counting the first and last day. A running ad counts up to the day we last saw
 * it. A past ad counts up to its planned end; without one (or stopped before it) we don't know when it
 * stopped, so null.
 */
export function daysRunning(ad: Dated): number | null {
  if (!ad.started_on) return null;
  const seen = ad.last_seen_at.slice(0, 10);
  const end = ad.active ? seen : ad.stops_on && ad.stops_on <= seen ? ad.stops_on : null;
  if (!end) return null;
  const days = dayNumber(end) - dayNumber(ad.started_on) + 1;
  return days >= 1 ? days : null;
}

/** Reach over all regions, or null when the source gave none. */
export function totalReach(ad: Pick<LibraryAdRow, "reach_eu" | "reach_uk" | "reach_br">): number | null {
  const known = [ad.reach_eu, ad.reach_uk, ad.reach_br].filter((n): n is number => n !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

/** Countries an ad reached, the largest reach first. */
export function adCountries(ad: Pick<LibraryAdRow, "reach_by_country">): string[] {
  return Object.entries(ad.reach_by_country)
    .sort(([a, x], [b, y]) => (y ?? 0) - (x ?? 0) || a.localeCompare(b))
    .map(([c]) => c);
}

export const AD_FORMATS: Record<AdFormat, string> = { image: "Image", video: "Video", text: "Text only", carousel: "Carousel" };

/** Countries TikTok's library covers (EU, EEA, UK, Switzerland, Brazil). */
const TIKTOK_COUNTRIES = "AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE GB CH BR".split(" ");
/** Where to look in TikTok's library, which searches one country at a time. */
export function tiktokLibraryCountries(known: string[], count = 4): string[] {
  return [...new Set([...known.filter((c) => TIKTOK_COUNTRIES.includes(c)), "GB", "DE", "FR", "ES"])].slice(0, count);
}

export const PLACEMENTS: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  audience_network: "Audience Network",
  messenger: "Messenger",
  whatsapp: "WhatsApp",
  oculus: "Meta Quest",
  threads: "Threads",
  streaming_services: "Streaming services",
  tiktok: "TikTok",
};

// Public pages. Never use the API's own ad_snapshot_url: it contains the access token.
export const metaAdUrl = (libraryId: string) => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(libraryId)}`;
export const metaPageAdsUrl = (pageId: string) => `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=${encodeURIComponent(pageId)}`;
/** TikTok's library, searching the past year for an advertiser in one country. */
export function tiktokLibraryUrl(advertiser: string, country: string, now = new Date()): string {
  const end = now.getTime();
  const q = new URLSearchParams({ region: country, start_time: String(end - 365 * DAY_MS), end_time: String(end), adv_name: advertiser, adv_biz_ids: "", query_type: "1", sort_type: "create_time,desc" });
  return `https://library.tiktok.com/ads?${q}`;
}
