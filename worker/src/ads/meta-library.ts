import { type AdFormat, addReach, type AdLibraryProvider, type AdQuery, type AdvertiserCandidate, AGE_GROUPS, type AgeGroup, type FoundAd, isSharedHost, type LibraryAd, type ProviderResult, type ReachByAge, type VideoFrames, websiteHost } from "@ma/core";
import { log } from "../log";
import type { WatchAds } from "./watch";

/**
 * Meta Ad Library API (GET /ads_archive).
 * https://www.facebook.com/ads/library/api/ and
 * https://developers.facebook.com/docs/graph-api/reference/ads_archive/ (read 2026-12-26)
 *
 * - The token is a user token of someone who confirmed their identity at facebook.com/ID.
 * - It never returns the landing page, the button type or the media.
 * - `ad_snapshot_url` and `paging.next` contain the token, so neither is ever requested, stored or logged.
 *   Only watch.ts opens the page behind the first one.
 */

const TIMEOUT_MS = 60_000;
/** The docs name error 613 but no waiting time, so wait an hour. */
export const RATE_LIMIT_WAIT_MS = 60 * 60_000;
const PAGE_SIZE = 100;
/** Per status (running, past). Keeps one large advertiser from using up the day's calls. */
const MAX_PAGES = 10;
const PAGES_PER_CALL = 10;
/** Searches among everybody's ads that run side by side; one takes 1 to 3 seconds. */
const SEARCHES_AT_ONCE = 5;
const SEARCH_SIZE = 100;
/** Per search: Meta may give less at a time than we ask for. */
const SEARCH_CALLS = 5;
/** Of one advertiser, the newest first. */
const VIDEOS_OF = 300;
const VIDEOS_CALLS = 4;
/**
 * Every place the library covers for ordinary ads: the EU, the UK and Brazil. Named one by one, because
 * the API answers "ALL" with an empty list and no error (tried on 2026-12-29).
 */
export const REACHED_COUNTRIES = [
  "AT", "BE", "BG", "BR", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GR", "HR",
  "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK",
];

const AD_FIELDS = [
  "id",
  "page_id",
  "page_name",
  "ad_creative_bodies",
  "ad_creative_link_titles",
  "ad_creative_link_descriptions",
  "ad_creative_link_captions",
  "ad_delivery_start_time",
  "ad_delivery_stop_time",
  "publisher_platforms",
  "languages",
  "eu_total_reach",
  "br_total_reach",
  "total_reach_by_location",
  "age_country_gender_reach_breakdown",
  "target_ages",
  "target_gender",
  "target_locations",
  "beneficiary_payers",
].join(",");

export interface ArchivedAd {
  id: string;
  page_id?: string;
  page_name?: string;
  ad_creative_bodies?: string[];
  ad_creative_link_titles?: string[];
  ad_creative_link_descriptions?: string[];
  ad_creative_link_captions?: string[];
  ad_delivery_start_time?: string;
  ad_delivery_stop_time?: string;
  publisher_platforms?: string[];
  languages?: string[];
  eu_total_reach?: number;
  br_total_reach?: number;
  total_reach_by_location?: { key: string; value: number | string }[];
  age_country_gender_reach_breakdown?: { country: string; age_gender_breakdowns?: { age_range?: string; male?: number; female?: number; unknown?: number }[] }[];
  target_ages?: (string | number)[];
  target_gender?: string;
  target_locations?: { name: string; excluded?: boolean }[];
  beneficiary_payers?: { payer?: string; beneficiary?: string; current?: boolean }[];
}

const texts = (xs: string[] | undefined) => [...new Set((xs ?? []).map((s) => s.trim()).filter(Boolean))];
const day = (iso: string | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const num = (n: unknown): number | null => (n === undefined || n === null || n === "" || !Number.isFinite(Number(n)) ? null : Number(n));

export function toLibraryAd(a: ArchivedAd, active: boolean, format: AdFormat | null = null): LibraryAd {
  const byLocation = new Map((a.total_reach_by_location ?? []).map((l) => [l.key.toUpperCase(), num(l.value)]));
  const countries: Record<string, number> = {};
  let ages: ReachByAge = {};
  for (const c of a.age_country_gender_reach_breakdown ?? []) {
    const reach = (c.age_gender_breakdowns ?? []).reduce((n, g) => n + (g.male ?? 0) + (g.female ?? 0) + (g.unknown ?? 0), 0);
    countries[c.country] = (countries[c.country] ?? 0) + reach;
    for (const g of c.age_gender_breakdowns ?? []) {
      // Meta also has a group "Unknown", which says nothing about anybody's age.
      if (AGE_GROUPS.includes(g.age_range as AgeGroup)) ages = addReach(ages, { [g.age_range as AgeGroup]: { men: g.male ?? 0, women: g.female ?? 0, unknown: g.unknown ?? 0 } });
    }
  }
  const payers = (a.beneficiary_payers ?? []).filter((p) => p.current !== false).map((p) => ({ payer: p.payer ?? "", beneficiary: p.beneficiary ?? "" }));
  return {
    external_id: a.id,
    platform: "meta",
    page_id: a.page_id ?? null,
    page_name: a.page_name ?? "",
    bodies: texts(a.ad_creative_bodies),
    link_titles: texts(a.ad_creative_link_titles),
    link_descriptions: texts(a.ad_creative_link_descriptions),
    link_captions: texts(a.ad_creative_link_captions),
    format,
    placements: (a.publisher_platforms ?? []).map((p) => p.toLowerCase()),
    languages: a.languages ?? [],
    started_on: day(a.ad_delivery_start_time),
    stops_on: day(a.ad_delivery_stop_time),
    active,
    reach_eu: byLocation.get("EU") ?? num(a.eu_total_reach),
    // The docs say "UK"; the API answers "GB".
    reach_uk: byLocation.get("GB") ?? byLocation.get("UK") ?? null,
    reach_br: byLocation.get("BR") ?? num(a.br_total_reach),
    reach_by_country: countries,
    reach_by_age: ages,
    targeting: {
      ...(a.target_ages?.length ? { ages: a.target_ages.map(String) } : {}),
      ...(a.target_gender ? { gender: a.target_gender } : {}),
      ...(a.target_locations?.length ? { locations: a.target_locations.map((l) => ({ name: l.name, excluded: !!l.excluded })) } : {}),
      ...(payers.length ? { payers } : {}),
    },
  };
}

/** A failure the caller handles; anything else is thrown. */
class Refused extends Error {
  constructor(readonly result: Extract<ProviderResult<never>, { ok: false }>) {
    super(result.message);
  }
}
class TooMuchData extends Error {}

type GraphError = { message?: string; code?: number; error_user_msg?: string };
const RATE_LIMIT_CODES = [4, 17, 32, 613];
/** 190/102: token expired or withdrawn. 10/200…299: the person or app may not read the library. */
const isAccessError = (code: number) => code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300);

export interface MetaLibraryOptions {
  token: string;
  version: string;
  fetch?: typeof fetch;
  now?: () => Date;
  watch?: WatchAds;
}

export class MetaAdLibrary implements AdLibraryProvider {
  readonly id = "meta_ad_library" as const;
  readonly platform = "meta" as const;
  constructor(private readonly o: MetaLibraryOptions) {}

  private async page(params: Record<string, string>, after: string | null): Promise<{ data: ArchivedAd[]; after: string | null }> {
    const url = new URL(`https://graph.facebook.com/${this.o.version}/ads_archive`);
    for (const [k, v] of Object.entries({ ad_type: "ALL", ad_reached_countries: JSON.stringify(REACHED_COUNTRIES), ...params, ...(after ? { after } : {}) })) url.searchParams.set(k, v);
    url.searchParams.set("access_token", this.o.token);
    let res: Response;
    let body: { data?: ArchivedAd[]; paging?: { cursors?: { after?: string }; next?: string }; error?: GraphError };
    try {
      res = await (this.o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      body = (await res.json()) as typeof body;
    } catch {
      // Without the error's own text: it can contain the address, and with it the token.
      throw new Refused({ ok: false, reason: "temporary", message: "Couldn't reach Meta's Ad Library." });
    }
    if (body.error || !res.ok) {
      const code = body.error?.code ?? 0;
      const message = (body.error?.error_user_msg || body.error?.message || `HTTP ${res.status}`).replaceAll(this.o.token, "…").slice(0, 400);
      if (RATE_LIMIT_CODES.includes(code) || res.status === 429) {
        throw new Refused({ ok: false, reason: "rate_limited", retryAt: new Date((this.o.now?.() ?? new Date()).getTime() + RATE_LIMIT_WAIT_MS), message });
      }
      if (isAccessError(code)) throw new Refused({ ok: false, reason: "needs_reauth", message });
      if (code === 1 && /reduce the amount of data/i.test(message)) throw new TooMuchData(message);
      if (code === 1 || code === 2 || res.status >= 500) throw new Refused({ ok: false, reason: "temporary", message });
      throw new Error(`Meta Ad Library: ${message} (code ${code})`);
    }
    // `next` is only a flag here: it's missing on the last page.
    return { data: body.data ?? [], after: body.paging?.next ? (body.paging.cursors?.after ?? null) : null };
  }

  /** Follows the pages. `complete` is false if there were more than `maxPages`. */
  private async all(params: Record<string, string>, limit: number, maxPages: number, maxCalls = Infinity): Promise<{ ads: ArchivedAd[]; complete: boolean }> {
    const ads: ArchivedAd[] = [];
    const max = limit * maxPages;
    let after: string | null = null;
    let size = limit;
    for (let calls = 0; ads.length < max && calls < maxCalls; calls++) {
      let r: Awaited<ReturnType<MetaAdLibrary["page"]>>;
      try {
        r = await this.page({ ...params, limit: String(size) }, after);
      } catch (e) {
        if (!(e instanceof TooMuchData)) throw e;
        if (size <= 5) throw new Refused({ ok: false, reason: "temporary", message: e.message });
        size = Math.max(5, Math.floor(size / 4));
        continue;
      }
      ads.push(...r.data);
      // An empty page means the end, whatever the paging says.
      if (!r.after || r.data.length === 0) return { ads, complete: true };
      after = r.after;
    }
    return { ads, complete: false };
  }

  private async guard<T>(fn: () => Promise<T>): Promise<ProviderResult<T>> {
    try {
      return { ok: true, data: await fn() };
    } catch (e) {
      if (e instanceof Refused) return e.result;
      throw e;
    }
  }

  findAdvertisers(name: string): Promise<ProviderResult<AdvertiserCandidate[]>> {
    // Commas separate phrases in an exact search; the API takes 100 characters.
    const terms = name.replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
    return this.guard(async () => {
      if (!terms) return [];
      const { ads } = await this.all({ search_terms: terms, search_type: "KEYWORD_EXACT_PHRASE", ad_active_status: "ALL", fields: "page_id,page_name,ad_creative_link_captions" }, 250, 2);
      const pages = new Map<string, AdvertiserCandidate>();
      for (const a of ads) {
        if (!a.page_id) continue;
        const p = pages.get(a.page_id) ?? { id: a.page_id, name: a.page_name ?? a.page_id, ads: 0, domains: [] };
        p.ads++;
        for (const c of a.ad_creative_link_captions ?? []) {
          const host = websiteHost(c);
          if (host && !isSharedHost(host) && !p.domains.includes(host)) p.domains.push(host);
        }
        pages.set(a.page_id, p);
      }
      return [...pages.values()].sort((a, b) => b.ads - a.ads);
    });
  }

  /** The first answers to each search. */
  searchVideos(queries: AdQuery[]): Promise<ProviderResult<FoundAd[]>> {
    return this.videos(queries.map((q) => ({
      q, size: SEARCH_SIZE, calls: SEARCH_CALLS,
      params: {
        search_terms: q.phrases.join(", ").slice(0, 100), search_type: "KEYWORD_EXACT_PHRASE",
        ...(q.from ? { ad_delivery_date_min: q.from } : {}), ...(q.to ? { ad_delivery_date_max: q.to } : {}),
      },
    })));
  }

  videosOf(pageIds: string[]): Promise<ProviderResult<FoundAd[]>> {
    // One by one: asked for together, the one with the most new ads would push out the others.
    return this.videos(pageIds.map((id) => ({ q: null, size: VIDEOS_OF, calls: VIDEOS_CALLS, params: { search_page_ids: `[${id}]` } })));
  }

  async videoFrames(adIds: string[]): Promise<ProviderResult<Map<string, VideoFrames>>> {
    if (!this.o.watch) throw new Error("This worker can't open videos.");
    return { ok: true, data: await this.o.watch(this.o.token, adIds) };
  }

  /** Several questions side by side. One that fails is skipped, unless none works or Meta wants us to stop. */
  private videos(questions: { q: AdQuery | null; params: Record<string, string>; size: number; calls: number }[]): Promise<ProviderResult<FoundAd[]>> {
    return this.guard(async () => {
      const today = (this.o.now?.() ?? new Date()).toISOString().slice(0, 10);
      const found = new Map<string, FoundAd>();
      const queue = [...questions];
      let answered = 0;
      let failure: Refused | null = null;
      let stop: Refused | null = null;
      await Promise.all(Array.from({ length: SEARCHES_AT_ONCE }, async () => {
        for (let x = queue.shift(); x && !stop; x = queue.shift()) {
          try {
            const { ads } = await this.all({ ...x.params, media_type: "VIDEO", ad_active_status: "ALL", fields: AD_FIELDS }, x.size, 1, x.calls);
            answered++;
            for (const a of ads) {
              const old = found.get(a.id);
              if (old) old.queries.push(...(x.q ? [x.q] : []));
              // The answer doesn't say whether an ad is running. Without an end it may be; runningAds knows.
              else found.set(a.id, { ad: toLibraryAd(a, !day(a.ad_delivery_stop_time) || day(a.ad_delivery_stop_time)! >= today, "video"), queries: x.q ? [x.q] : [] });
            }
          } catch (e) {
            if (!(e instanceof Refused)) throw e;
            if (e.result.reason === "temporary") failure = e;
            else stop = e;
          }
        }
      }));
      // TypeScript doesn't see what the callbacks above assign.
      const refused = (stop ?? (answered === 0 ? failure : null)) as Refused | null;
      if (refused) throw refused;
      return [...found.values()];
    });
  }

  runningAds(pageIds: string[]): Promise<ProviderResult<string[]>> {
    return this.guard(async () => {
      const ids: string[] = [];
      for (let i = 0; i < pageIds.length; i += PAGES_PER_CALL) {
        const r = await this.all({ search_page_ids: `[${pageIds.slice(i, i + PAGES_PER_CALL).join(",")}]`, ad_active_status: "ACTIVE", media_type: "VIDEO", fields: "id" }, 500, 4);
        ids.push(...r.ads.map((a) => a.id));
      }
      return ids;
    });
  }

  listAds(pageIds: string[]) {
    return this.guard(async () => {
      const ads = new Map<string, { ad: ArchivedAd; active: boolean }>();
      const notes: string[] = [];
      const format = new Map<string, AdFormat>();
      for (let i = 0; i < pageIds.length; i += PAGES_PER_CALL) {
        // IDs are 64-bit: written into the text, never turned into a number.
        const pages = { search_page_ids: `[${pageIds.slice(i, i + PAGES_PER_CALL).join(",")}]` };
        // The answer doesn't say whether an ad is running, so ask for the two groups separately. Running
        // ones last: an ad that starts in between counts as running.
        for (const status of ["INACTIVE", "ACTIVE"] as const) {
          const r = await this.all({ ...pages, ad_active_status: status, fields: AD_FIELDS }, PAGE_SIZE, MAX_PAGES);
          for (const ad of r.ads) ads.set(ad.id, { ad, active: status === "ACTIVE" });
          if (!r.complete) notes.push(`Only the first ${PAGE_SIZE * MAX_PAGES} ${status === "ACTIVE" ? "running" : "past"} ads Meta returned are shown.`);
        }
        // Nor does it say what kind of media an ad has, but it can be asked for one kind at a time.
        try {
          for (const [media, f] of [["IMAGE", "image"], ["MEME", "image"], ["VIDEO", "video"], ["NONE", "text"]] as const) {
            if (ads.size === 0) break;
            const r = await this.all({ ...pages, ad_active_status: "ALL", media_type: media, fields: "id" }, 500, 4);
            for (const ad of r.ads) format.set(ad.id, f);
          }
        } catch (e) {
          // The ads themselves are more useful than their format.
          if (!(e instanceof Refused)) throw e;
          log.warn("ad formats not read", { reason: e.result.reason });
          notes.push("Some formats are missing because Meta stopped answering.");
        }
      }
      return {
        ads: [...ads.values()].map(({ ad, active }) => toLibraryAd(ad, active, format.get(ad.id) ?? null)),
        incomplete: notes.length ? [...new Set(notes)].join(" ") : null,
      };
    });
  }
}
