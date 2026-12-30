import { normalName, shortName } from "../ads/match";
import { websiteHost } from "../ads/input";

/**
 * Apple's public App Store endpoints: app search and lookup (documented), and the customer review
 * feed. The feed has no documentation and may stop one day; everything that depends on it is here.
 */

export interface StoreApp {
  app_id: string;
  name: string;
  developer: string;
  url: string;
  website: string | null;
  /** Oldest iOS version it runs on. */
  min_os?: string;
}

export interface StoreReview {
  id: string;
  country: string;
  rating: number;
  title: string;
  body: string;
  /** YYYY-MM-DD */
  date: string;
}

/** The number and store in an App Store link; null if it isn't one. */
export function parseAppStoreLink(text: string): { app_id: string; country: string } | null {
  let url: URL;
  try {
    const t = text.trim();
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (!["apps.apple.com", "itunes.apple.com"].includes(url.hostname.toLowerCase())) return null;
  const app_id = /\/id(\d{5,15})(?:\/|$)/.exec(url.pathname)?.[1];
  if (!app_id) return null;
  return { app_id, country: /^\/([a-z]{2})\//i.exec(url.pathname)?.[1]?.toLowerCase() ?? "us" };
}

type RawApp = { trackId?: number; trackName?: string; sellerName?: string; sellerUrl?: string; trackViewUrl?: string; minimumOsVersion?: string };

function toApp(r: RawApp): StoreApp | null {
  if (!r.trackId || !r.trackName) return null;
  // Without Apple's tracking parameter, and only ever an App Store address.
  const link = parseAppStoreLink(r.trackViewUrl ?? "");
  return {
    app_id: String(r.trackId),
    name: r.trackName.trim().slice(0, 200),
    developer: (r.sellerName ?? "").trim().slice(0, 200),
    url: `https://apps.apple.com/${link?.country ?? "us"}/app/id${r.trackId}`,
    website: r.sellerUrl ? websiteHost(r.sellerUrl) : null,
    ...(r.minimumOsVersion ? { min_os: r.minimumOsVersion } : {}),
  };
}

type Label = { label?: string };
type RawEntry = { id?: Label; updated?: Label; title?: Label; content?: Label; "im:rating"?: Label };

/** The reviews on one page of the feed. One review comes as an object instead of a list. */
export function readReviewPage(json: unknown, country: string): StoreReview[] {
  const entry = (json as { feed?: { entry?: RawEntry | RawEntry[] } } | null)?.feed?.entry;
  return (Array.isArray(entry) ? entry : entry ? [entry] : []).flatMap((e) => {
    const rating = Number(e["im:rating"]?.label);
    const id = e.id?.label;
    // Older feeds start with the app itself, which has no rating.
    if (!id || !(rating >= 1 && rating <= 5)) return [];
    const clean = (l: Label | undefined) => (l?.label ?? "").replace(/\s+/g, " ").trim();
    return [{ id, country, rating, title: clean(e.title), body: clean(e.content), date: (e.updated?.label ?? "").slice(0, 10) }];
  });
}

const sameHost = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/** The competitor's own app among search results: same website, or the only one with the same name. */
export function matchApp(found: StoreApp[], who: { name: string; website: string | null }): { app: StoreApp; by: "website" | "name" } | null {
  const names = new Set([who.name, shortName(who.name)].map(normalName).filter(Boolean));
  const named = found.filter((a) => names.has(normalName(a.name)) || names.has(normalName(shortName(a.name))));
  const site = who.website;
  const bySite = site ? found.filter((a) => a.website && sameHost(a.website, site)) : [];
  // A company can have several apps: then the name decides between them.
  const both = bySite.filter((a) => named.includes(a));
  const app = both[0] ?? (bySite.length === 1 ? bySite[0] : undefined);
  if (app) return { app, by: "website" };
  return named.length === 1 ? { app: named[0]!, by: "name" } : null;
}

/** Which pages of the feed are read for one app: 50 reviews each. Our market reads English. */
const READS = ["us", "gb", "ca", "au"].flatMap((country) => [
  { country, sort: "mosthelpful", page: 1 },
  { country, sort: "mostrecent", page: 1 },
  { country, sort: "mostrecent", page: 2 },
]);
const AT_ONCE = 4;

export class AppStoreError extends Error {}

export interface AppStoreOptions {
  fetch?: typeof fetch;
  /** Waits before asking again for a page that came back empty. */
  sleep?: (ms: number) => Promise<void>;
}

export class AppStore {
  constructor(private readonly o: AppStoreOptions = {}) {}

  private async json(url: string): Promise<unknown> {
    try {
      const res = await (this.o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`answered ${res.status}`);
      return await res.json();
    } catch (e) {
      throw new AppStoreError(`The App Store ${(e as Error).message.startsWith("answered") ? (e as Error).message : "didn't answer"}.`);
    }
  }

  private async apps(path: string): Promise<StoreApp[]> {
    const { results } = (await this.json(`https://itunes.apple.com/${path}`)) as { results?: RawApp[] };
    return (results ?? []).map(toApp).filter((a): a is StoreApp => !!a);
  }

  search(name: string): Promise<StoreApp[]> {
    return this.apps(`search?${new URLSearchParams({ term: name, entity: "software", country: "us", limit: "10" })}`);
  }

  async lookUp(app_id: string, country = "us"): Promise<StoreApp | null> {
    return (await this.apps(`lookup?${new URLSearchParams({ id: app_id, entity: "software", country })}`)).find((a) => a.app_id === app_id) ?? null;
  }

  /** The most helpful and the newest reviews. Throws only if Apple refused every page. */
  async reviews(app_id: string): Promise<StoreReview[]> {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const byId = new Map<string, StoreReview>();
    const failures: Error[] = [];
    const queue = [...READS];
    const read = async (r: (typeof READS)[number]) => {
      const page = async () => readReviewPage(await this.json(`https://itunes.apple.com/${r.country}/rss/customerreviews/page=${r.page}/id=${app_id}/sortby=${r.sort}/json`), r.country);
      try {
        let list = await page();
        if (list.length === 0) {
          // The feed now and then answers with an empty page that does have reviews.
          await sleep(500);
          list = await page();
        }
        for (const review of list) byId.set(review.id, review);
      } catch (e) {
        failures.push(e as Error);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let r = queue.shift(); r; r = queue.shift()) await read(r);
    }));
    if (failures.length === READS.length) throw failures[0]!;
    return [...byId.values()];
  }
}
