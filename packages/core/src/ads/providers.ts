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

/** One search among everybody's video ads. */
export interface AdQuery {
  /** The ad has to contain every one of them, word for word: in its text, its picture or what is said in it. */
  phrases: string[];
  /** Only ads that ran between these days (YYYY-MM-DD). */
  from?: string;
  to?: string;
}

export interface FoundAd {
  ad: LibraryAd;
  /** The searches that found it. */
  queries: AdQuery[];
}

export interface VideoFrames {
  seconds: number;
  /** JPEGs in order, from the first second to the end. Only to look at: never stored. */
  pictures: Uint8Array[];
}

export interface OpenedVideos {
  /** By the library's id. Ads whose video doesn't open are missing. */
  frames: Map<string, VideoFrames>;
  /** The library shows these ads without their video: Meta took it down, mostly for breaking its rules. */
  removed: string[];
  /** Not tried yet: the time was up. */
  left: string[];
}

export interface AdLibraryProvider {
  id: "meta_ad_library" | "sample";
  platform: AdPlatform;
  findAdvertisers(name: string): Promise<ProviderResult<AdvertiserCandidate[]>>;
  /** All ads of the advertisers, running and past, as far back as the source goes. */
  listAds(advertiserIds: string[]): Promise<ProviderResult<LibraryAds>>;
  /** Video ads of anybody. Whether one is still running is only a guess here: see runningAds. */
  searchVideos(queries: AdQuery[]): Promise<ProviderResult<FoundAd[]>>;
  /** The newest video ads of these advertisers, a few hundred each. Whether one still runs is a guess here too. */
  videosOf(advertiserIds: string[]): Promise<ProviderResult<FoundAd[]>>;
  /** A few pictures out of each ad's video, by the library's id. */
  videoFrames(adIds: string[]): Promise<ProviderResult<OpenedVideos>>;
  /** The library's ids of the ads these advertisers are running now. */
  runningAds(advertiserIds: string[]): Promise<ProviderResult<string[]>>;
}

/** What Meta's library covers. Shown wherever there are no ads, so "none" isn't read as "never advertises". */
export const META_LIBRARY_COVERAGE = "Meta only shows ads that reached the EU, the UK or Brazil in the past year.";
