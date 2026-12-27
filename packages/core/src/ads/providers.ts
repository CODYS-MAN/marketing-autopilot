import type { AdPlatform, LibraryAd } from "./types";

/**
 * Every source of competitor ads sits behind this interface, so one can be added or swapped without
 * touching the jobs or the screens. The worker holds the implementations; tests use fakes.
 */

/** Answers a source can give besides data. Anything else is a bug and is thrown. */
export type ProviderResult<T> =
  | { ok: true; data: T }
  /** Asked too often; try again at `retryAt`. */
  | { ok: false; reason: "rate_limited"; retryAt: Date; message: string }
  /** The login expired, was withdrawn, or isn't allowed to read the library. */
  | { ok: false; reason: "needs_reauth"; message: string }
  /** Try again later. */
  | { ok: false; reason: "temporary"; message: string };

export interface AdvertiserCandidate {
  /** The library's id for the advertiser (Meta: Facebook Page ID). */
  id: string;
  name: string;
  /** Ads seen while searching. */
  ads: number;
  /** Domains shown in those ads' link area. */
  domains: string[];
}

export interface LibraryAds {
  ads: LibraryAd[];
  /** Set when not everything could be read, in words for the dashboard. */
  incomplete: string | null;
}

export interface AdLibraryProvider {
  id: "meta_ad_library" | "sample";
  platform: AdPlatform;
  findAdvertisers(name: string): Promise<ProviderResult<AdvertiserCandidate[]>>;
  /** All ads of the advertisers, running and past, as far back as the source goes. */
  listAds(advertiserIds: string[]): Promise<ProviderResult<LibraryAds>>;
}

/** What Meta's library covers. Shown wherever there are no ads, so "none" isn't read as "never advertises". */
export const META_LIBRARY_COVERAGE = "Meta only shows ads that reached the EU, the UK or Brazil in the past year.";
