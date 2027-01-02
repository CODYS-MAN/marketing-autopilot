import { addReach, peopleWords, reachedPeople } from "../ads/audience";
import { adCountries, daysRunning, metaAdUrl, totalReach } from "../ads/library";
import { shortName } from "../ads/match";
import type { LibraryAdRow } from "../ads/types";
import { cut } from "../cut";
import type { AdMessage, Confidence } from "./types";

/**
 * Turns single ads into messages (all ads of one competitor that say the same) and counts what speaks
 * for them. What competitors spend or earn is not public, so these are signals, not results.
 */

export type PlanAd = Pick<
  LibraryAdRow,
  | "id" | "competitor_id" | "provider" | "platform" | "external_id" | "bodies" | "link_titles" | "format" | "started_on" | "stops_on" | "active"
  | "reach_eu" | "reach_uk" | "reach_br" | "reach_by_country" | "reach_by_age" | "targeting" | "cta" | "landing_url" | "hook" | "link_url" | "last_seen_at"
>;

/** What one analysis reads: enough for the patterns, within a sensible size and price. */
export const MAX_MESSAGES = 60;
const FIRST_ROUND = 12;
const TEXT_CHARS = 500;
const EXAMPLES = 3;

/** A break this long between two starts counts as bringing a message back. */
const BREAK_DAYS = 30;
const LONG_DAYS = 30;
const MANY_ADS = 5;

const DAY_MS = 86_400_000;
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();
const textOf = (a: PlanAd) => squeeze(a.bodies[0] || a.link_titles[0] || "");
/** Same words, whatever the emoji, spacing and punctuation. */
const sameText = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 120);

function relaunches(starts: string[]): number {
  const days = [...new Set(starts)].sort().map((d) => Date.parse(`${d}T00:00:00Z`) / DAY_MS);
  return days.filter((d, i) => i > 0 && d - days[i - 1]! > BREAK_DAYS).length;
}

const adUrl = (a: PlanAd) => a.link_url || (a.provider === "meta_ad_library" && a.external_id ? metaAdUrl(a.external_id) : "");

/** What speaks for a message, in words. Each one is a separate signal. */
export function messageSignals(m: Pick<AdMessage, "longest_days" | "ads" | "relaunches">): string[] {
  return [
    m.longest_days !== null && m.longest_days >= LONG_DAYS ? `one ad ran ${m.longest_days} days` : "",
    m.ads >= MANY_ADS ? `${m.ads} ads say the same` : "",
    m.relaunches > 0 ? `brought back ${m.relaunches === 1 ? "once" : `${m.relaunches} times`}` : "",
  ].filter(Boolean);
}

/** For the order only: never shown, and never called a result. */
function weight(m: AdMessage): number {
  return Math.log2(1 + m.ads) + (m.running > 0 ? 1.5 : 0) + Math.min(m.longest_days ?? 0, 180) / 30 + Math.min(m.relaunches, 3) + (m.reach ? Math.log10(m.reach + 1) / 2 : 0);
}

/** One line of facts about a message, written by code. */
export function messageFacts(m: AdMessage): string {
  const people = reachedPeople(m.people ?? {});
  const formats = Object.entries(m.formats).sort(([, a], [, b]) => b - a).map(([f]) => f);
  return [
    m.ads === 1 ? "1 ad" : `${m.ads.toLocaleString("en-US")} ads`,
    m.running ? `${m.running.toLocaleString("en-US")} running` : "none running",
    m.longest_days !== null && `longest ${m.longest_days} ${m.longest_days === 1 ? "day" : "days"}${m.longest_so_far ? " so far" : ""}`,
    m.relaunches > 0 && `brought back ${m.relaunches === 1 ? "once" : `${m.relaunches} times`}`,
    m.reach !== null && `reached ${m.reach.toLocaleString("en-US")}${people ? ` (${peopleWords(people)})` : ""}`,
    formats.length > 0 && formats.join(", "),
    m.countries.length > 0 && m.countries.slice(0, 4).join(", "),
  ].filter(Boolean).join(" · ");
}

/** Every message with its ads: not sorted, not cut, not numbered. */
export function messageGroups(ads: PlanAd[], competitors: { id: string; name: string }[]): { groups: { message: AdMessage; ads: PlanAd[] }[]; withoutText: number } {
  const names = new Map(competitors.map((c) => [c.id, shortName(c.name)]));
  const groups = new Map<string, PlanAd[]>();
  let withoutText = 0;
  for (const a of ads) {
    if (!names.has(a.competitor_id)) continue;
    const text = sameText(textOf(a)) || sameText(a.hook);
    if (!text) {
      withoutText++;
      continue;
    }
    const key = `${a.competitor_id} ${a.platform} ${text}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const all = [...groups.values()].map((list) => {
    const ranked = list.map((a) => ({ a, days: daysRunning(a) })).sort((x, y) => (y.days ?? 0) - (x.days ?? 0) || Number(y.a.active) - Number(x.a.active) || x.a.id.localeCompare(y.a.id));
    const first = ranked[0]!.a;
    const starts = list.map((a) => a.started_on).filter((d): d is string => !!d).sort();
    const days = ranked.map((r) => r.days).filter((d): d is number => d !== null);
    const reach = list.map(totalReach).filter((r): r is number => r !== null);
    const formats: AdMessage["formats"] = {};
    for (const a of list) if (a.format) formats[a.format] = (formats[a.format] ?? 0) + 1;
    const byCountry: Record<string, number> = {};
    for (const a of list) for (const c of adCountries(a)) byCountry[c] = (byCountry[c] ?? 0) + (a.reach_by_country[c] ?? 0);
    const pick = (f: (a: PlanAd) => string) => ranked.map((r) => squeeze(f(r.a))).find(Boolean) ?? "";
    const message: AdMessage = {
      n: 0,
      competitor_id: first.competitor_id,
      competitor: names.get(first.competitor_id)!,
      platform: first.platform,
      text: cut(textOf(first), TEXT_CHARS),
      hook: pick((a) => a.hook),
      ads: list.length,
      running: list.filter((a) => a.active).length,
      first_started: starts[0] ?? null,
      last_started: starts.at(-1) ?? null,
      longest_days: days.length ? Math.max(...days) : null,
      longest_so_far: ranked.some((r) => r.a.active && r.days !== null && r.days === Math.max(...days)),
      relaunches: relaunches(starts),
      reach: reach.length ? reach.reduce((x, y) => x + y, 0) : null,
      people: list.reduce((sum, a) => addReach(sum, a.reach_by_age), {}),
      countries: adCountries({ reach_by_country: byCountry }),
      formats,
      cta: pick((a) => a.cta),
      landing_url: pick((a) => a.landing_url),
      examples: ranked.slice(0, EXAMPLES).map(({ a, days: d }) => ({ id: a.id, url: adUrl(a), format: a.format, started_on: a.started_on, days: d, has_hook: !!a.hook })),
      angle: "",
      offer: "",
    };
    return { message, ads: ranked.map((r) => r.a) };
  });
  return { groups: all, withoutText };
}

export function groupMessages(ads: PlanAd[], competitors: { id: string; name: string }[]): { messages: AdMessage[]; withoutText: number } {
  const { groups, withoutText } = messageGroups(ads, competitors);
  const all = groups.map((g) => g.message);
  // Every competitor gets a fair share first, so one with 1,300 ads doesn't hide the others.
  const strongest = all.sort((a, b) => weight(b) - weight(a) || a.text.localeCompare(b.text));
  const taken = new Map<string, number>();
  const fair = strongest.filter((m) => {
    const n = (taken.get(m.competitor_id) ?? 0) + 1;
    taken.set(m.competitor_id, n);
    return n <= FIRST_ROUND;
  });
  const chosen = new Set([...new Set([...fair, ...strongest])].slice(0, MAX_MESSAGES));
  return { messages: strongest.filter((m) => chosen.has(m)).map((m, i) => ({ ...m, n: i + 1 })), withoutText };
}

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
export const lower = (a: Confidence, b: Confidence): Confidence => (RANK[a] <= RANK[b] ? a : b);

/**
 * The most a conclusion may claim, given its ads. High needs two competitors, one of them with two
 * separate signals; a conclusion that rests on web pages alone stays low.
 */
export function confidenceCap(messages: AdMessage[]): Confidence {
  const strong = messages.filter((m) => messageSignals(m).length > 0);
  const several = strong.some((m) => messageSignals(m).length > 1);
  const who = new Set(strong.map((m) => m.competitor_id)).size;
  if (who > 1 && several) return "high";
  return who > 1 || several ? "medium" : "low";
}

/** An ad out of a search has Meta's number and no row of its own, so nobody can describe its opening there. */
const hasRow = (id: string) => !/^\d+$/.test(id);

/** Video ads worth watching first: the strongest messages whose opening nobody has described yet. */
export function toWatch(messages: AdMessage[], count = 5): { message: AdMessage; ad: AdMessage["examples"][number] }[] {
  return messages
    .filter((m) => !m.hook && (m.formats.video ?? 0) > 0)
    .flatMap((message) => {
      const ad = message.examples.find((e) => e.format === "video" && e.url && hasRow(e.id));
      return ad ? [{ message, ad }] : [];
    })
    .slice(0, count);
}

/** Public pages to look at by hand, for one country. */
export const libraryLinks = (market: string, pages: { name: string; page_id: string }[]) => ({
  meta: pages.map((p) => ({ name: p.name, url: `https://www.facebook.com/ads/library/?${new URLSearchParams({ active_status: "active", ad_type: "all", country: market, view_all_page_id: p.page_id })}` })),
  metaSearch: (term: string) => `https://www.facebook.com/ads/library/?${new URLSearchParams({ active_status: "active", ad_type: "all", country: market, q: term, search_type: "keyword_unordered" })}`,
  tiktokSearch: (term: string) => `https://www.tiktok.com/search?${new URLSearchParams({ q: term })}`,
  tiktok: `https://ads.tiktok.com/business/creativecenter/inspiration/topads/pc/en?${new URLSearchParams({ region: market, period: "30" })}`,
});
