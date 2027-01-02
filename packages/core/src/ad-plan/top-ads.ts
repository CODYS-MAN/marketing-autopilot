import { z } from "zod";
import { peopleWithin } from "../ads/audience";
import type { AdQuery, FoundAd } from "../ads/providers";
import { normalName } from "../ads/match";
import { isSharedHost, websiteHost } from "../ads/input";
import type { AdsIdentity, ReachByAge } from "../ads/types";
import { ages } from "./analysis";
import { confidenceCap, messageFacts, messageGroups, type PlanAd } from "./messages";
import { allowed, clean, DATA_ONLY, JUDGE_RULES, type PlanBrand, productPart, provenIn, real, secretsIn, withoutTags } from "./shared";
import type { AdMessage, AudienceIdea, PlanAnalysis, TopAd, TopAds, TopKind, VideoLook } from "./types";

/**
 * "Find top rated ad": the video ads worth learning from, for one suggested audience, out of everybody's ads.
 * No library publishes ratings or results. The order comes from what Meta does publish, counted by code;
 * Claude only chooses the words to search for and throws out what doesn't fit.
 */

export const TOP_SHOWN = 5;
/** Of one advertiser, and the second only if there is room: a big one shouldn't fill the list. */
const PER_ADVERTISER = 2;
const CANDIDATES = 40;
const CANDIDATES_EACH = 3;

export type For = Pick<AudienceIdea, "name" | "who" | "age_min" | "age_max" | "message">;

// ---------------------------------------------------------------------------------------------
// What to search for
// ---------------------------------------------------------------------------------------------

const PRODUCTS = 10;
/** Meta answers with the newest ads first, so the year is searched in parts: older ads have shown that they last. */
const PARTS = [[0, 14], [15, 45], [46, 120], [121, 330]] as const;

export const TopWordsSchema = z.object({
  products: z.array(z.string()).describe(`${PRODUCTS} different phrases of 1 to 3 words`),
});
export type TopWords = z.infer<typeof TopWordsSchema>;

export const audiencePart = (a: For) => `<audience name="${clean(a.name).replace(/"/g, "")}">
${clean(a.who)} They are ${ages(a)}.
What we want to tell them: ${clean(a.message)}
</audience>`;

export const topWordsSystem = `You find words for a search in an ad library. The search finds an ad only if it contains the words exactly, in its text, its picture or its speech. ${DATA_ONLY}`;
export const topWordsRequest = (b: PlanBrand, a: For) => `${productPart(b)}

${audiencePart(a)}

We want to find video ads of other apps and services for the same people or the same problem.
products: ${PRODUCTS} phrases such ads really contain, in English, lower case: what the thing is called ("study app") or what it does ("block apps"). Short and common beats clever. Cover our kind of product, and other products these people use for the same wish. No brand names.`;

/** Commas separate phrases in Meta's search. */
const phrase = (s: string) => clean(s.replace(/[,"']/g, " ")).toLowerCase().slice(0, 40).trim();
const each = (list: string[], count: number) => [...new Set(list.map(phrase))].filter((p) => p.length >= 2).slice(0, count);
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

/** The newest part has no end: Meta's day starts hours after ours, and it refuses a date that is still ahead there. */
export const topQueries = (w: TopWords, now: Date): AdQuery[] =>
  each(w.products, PRODUCTS).flatMap((p) => PARTS.map(([to, from]) => ({ phrases: [p], from: daysBefore(now, from), ...(to ? { to: daysBefore(now, to) } : {}) })));

/** For the line "Searched for". */
export const topWordsShown = (queries: AdQuery[]) => [...new Set(queries.map((q) => q.phrases[0]!))];

// ---------------------------------------------------------------------------------------------
// Candidates: everything found, counted and put in order by code
// ---------------------------------------------------------------------------------------------

export interface TopCandidate {
  message: AdMessage;
  site: string;
  watch: string;
  in_ages: number | null;
  /** What its video looks like, if it was looked at. */
  look: VideoLook | null;
}

/** Services that count clicks: their address says nothing about whose ad it is. */
const COUNTS_CLICKS = /(^|\.)([a-z0-9-]+\.link|onelink\.me|adj\.st|bit\.ly|app\.goo\.gl|linktr\.ee)$/;

/**
 * For the order only: never shown, and never called a result. An advertiser stops paying for an ad that
 * doesn't work, so lasting, being repeated and reaching many of the right people all count.
 */
function rank(m: AdMessage, inAges: number | null): number {
  return Math.log10(1 + (inAges ?? 0)) * 1.2 + Math.min(m.longest_days ?? 0, 120) / 40 + (m.running > 0 ? 1 : 0) + Math.min(Math.log2(m.ads), 4) / 2 + Math.min(m.relaunches, 2) / 2;
}
/** An ad for somebody else: hardly anyone it reached is of these ages. */
const LEAST_SHARE = 0.05;
const forThem = (m: AdMessage, inAges: number | null) => inAges === null || isForThem(m.people!, inAges);
export const isForThem = (people: ReachByAge, inAges: number) => inAges > 0 && inAges >= LEAST_SHARE * peopleWithin(people, 13, 65);
/** Too young and too small to say anything. */
const shows = (m: AdMessage, inAges: number | null) => (m.longest_days ?? 0) >= 14 || (inAges ?? 0) >= 1000;

export interface TopPool {
  found: FoundAd[];
  /** Ads of our competitors, read every day. */
  saved: PlanAd[];
  competitors: { id: string; name: string }[];
  pages: Pick<AdsIdentity, "competitor_id" | "external_id">[];
  /** Ids of found ads that are running, for the advertisers we asked about. */
  running?: { pages: Set<string>; ads: Set<string> };
  now: Date;
}

/** Everybody's video ads in one shape, a competitor's under its own name. */
export function pooled(o: TopPool) {
  const owner = new Map(o.pages.map((p) => [p.external_id, p.competitor_id]));
  const names = new Map(o.competitors.map((c) => [c.id, c.name]));
  const byId = new Map(o.found.map((f) => [f.ad.external_id, f.ad]));
  const saved = o.saved.filter((a) => a.format === "video");
  const known = new Set(saved.map((a) => a.external_id));
  const pageOf = new Map<string, string>();
  const fresh = o.found.filter((f) => !known.has(f.ad.external_id)).map(({ ad }): PlanAd => {
    const page = ad.page_id ?? normalName(ad.page_name);
    const competitor_id = owner.get(page) ?? `page:${page}`;
    if (!names.has(competitor_id)) names.set(competitor_id, ad.page_name || "Unknown advertiser");
    if (ad.page_id) pageOf.set(competitor_id, ad.page_id);
    const active = o.running?.pages.has(page) ? o.running.ads.has(ad.external_id) : ad.active;
    return { ...ad, active, id: ad.external_id, competitor_id, provider: "meta_ad_library", cta: "", landing_url: "", hook: "", link_url: "", last_seen_at: o.now.toISOString() };
  });
  const all = [...saved, ...fresh];
  return {
    all,
    names: [...names].map(([id, name]) => ({ id, name })),
    looked: { ads: all.length, advertisers: new Set(all.map((a) => a.competitor_id)).size },
    /** The advertiser's own website, if the link of an ad shows it. */
    siteOf: (ads: PlanAd[]) => ads.flatMap((a) => (a.external_id && byId.get(a.external_id)?.link_captions) || []).map((c) => websiteHost(c)).find((h) => h && !isSharedHost(h) && !COUNTS_CLICKS.test(h)) ?? "",
    pagesOf: (list: TopCandidate[]) => [...new Set(list.map((c) => pageOf.get(c.message.competitor_id)).filter((p): p is string => !!p))],
  };
}

export const inAges = (reach: ReachByAge, a: Pick<AudienceIdea, "age_min" | "age_max">) => peopleWithin(reach, a.age_min, a.age_max);
/** Meta's numbers by age and country add up to a little more than its own total: someone seen in two countries counts twice. A part is never shown as larger than the whole. */
export const atMost = (people: number, m: Pick<AdMessage, "reach">) => (m.reach === null ? people : Math.min(people, m.reach));
export const numbered = (list: TopCandidate[]) => list.slice(0, CANDIDATES).map((c, i) => ({ ...c, message: { ...c.message, n: i + 1 } }));

export function topCandidates(o: TopPool & { audience: Pick<AudienceIdea, "age_min" | "age_max"> }): { candidates: TopCandidate[]; looked: TopAds["looked"]; pages: string[] } {
  const pool = pooled(o);
  const list = messageGroups(pool.all, pool.names).groups.map(({ message, ads }): TopCandidate => {
    const in_ages = Object.keys(message.people ?? {}).length > 0 ? atMost(inAges(message.people!, o.audience), message) : null;
    // One of a kind is enough to watch: the one most people of these ages saw.
    const best = [...ads].sort((a, b) => inAges(b.reach_by_age, o.audience) - inAges(a.reach_by_age, o.audience))[0]!;
    const first = message.examples.find((e) => e.id === best.id) ?? messageGroups([best], [{ id: best.competitor_id, name: message.competitor }]).groups[0]!.message.examples[0]!;
    return { message: { ...message, examples: [first, ...message.examples.filter((e) => e.id !== first.id)].slice(0, 3) }, site: pool.siteOf(ads), watch: first.url, in_ages, look: null };
  });
  const ordered = list
    .filter((c) => c.watch && forThem(c.message, c.in_ages) && shows(c.message, c.in_ages))
    .sort((a, b) => rank(b.message, b.in_ages) - rank(a.message, a.in_ages) || a.watch.localeCompare(b.watch));
  const taken = new Map<string, number>();
  const candidates = numbered(ordered.filter((c) => {
    const n = (taken.get(c.message.competitor_id) ?? 0) + 1;
    taken.set(c.message.competitor_id, n);
    return n <= CANDIDATES_EACH;
  }));
  return { candidates, looked: pool.looked, pages: pool.pagesOf(candidates) };
}

// ---------------------------------------------------------------------------------------------
// The choice
// ---------------------------------------------------------------------------------------------

export const topSystem = (b: PlanBrand) => `You are the creative lead for the video ads of ${b.name}. You look for ads of others that are worth learning from.

${productPart(b)}

How to judge ads:
${JUDGE_RULES}

Write plain, everyday English in short sentences.

${DATA_ONLY}`;

const candidatePart = (c: TopCandidate, a: For) => {
  const m = c.message;
  return `<ad number="${m.n}" advertiser="${clean(m.competitor).replace(/"/g, "")}"${c.site ? ` website="${clean(c.site)}"` : ""} facts="${messageFacts(m)}${c.in_ages === null ? "" : `; people ${ages(a)}: ${c.in_ages.toLocaleString("en-US")}`}">
${clean(m.text)}${c.look ? `\nWhat happens in the video: ${clean(c.look.video)}\nIts look: ${clean(c.look.style)}` : ""}
</ad>`;
};

export const topRequest = (o: { kind: TopKind; audience: For; candidates: TopCandidate[] }) => `${audiencePart(o.audience)}

Video ads out of Meta's ad library, ${o.kind === "ai" ? "made with AI, entirely or in part, those that reached the most of these people first. Somebody looked at a few pictures of each video:" : "those with the strongest signals first. We only have their text, not the videos:"}
${o.candidates.map((c) => candidatePart(c, o.audience)).join("\n")}

Choose up to ${TOP_SHOWN * 2} that could be a model for our own ad to these people. ${o.kind === "ai"
  ? "All of these advertisers are our rivals, so judge the idea of the ad: could we tell it for our product? Many ads made with AI are little stories that name the app only at the end, and that is fine. Leave out an ad only if it is for something else than such an app, or if nothing of it would work for us."
  : "An ad fits if it is for an app, a tool or a service that helps similar people with a similar wish or problem, and its idea would also work for our product. Leave out everything else, however large: stories, shops, events, agencies, jobs, music, ads for business customers. Fewer good ones are better than a full list."}${o.kind === "ai" ? `

If a person made with AI talks as if they used the app, don't tell us to take that over: it would be an invented customer. Say under "change" what we show instead.` : ""}`;

export const TopAdsSchema = z.object({
  ads: z.array(z.object({
    ad: z.number().int().describe("Its number"),
    english: z.string().describe("Only if its text isn't in English: what it says, in English, at most 45 words. Otherwise empty"),
    why: z.string().describe("What suggests that it works for these people, at most 30 words. Only from the facts and the text. No spend, clicks or costs"),
    keep: z.string().describe("What we can take over from it: the situation it opens with, the order it tells things in, its tone. At most 35 words. Only what you were told: don't describe pictures you can't see"),
    change: z.string().describe("What has to be ours instead, at most 25 words"),
  })),
  note: z.string().describe("If fewer than 3 ads fit: why, in one short sentence. Otherwise empty"),
});
export type TopAdsAnswer = z.infer<typeof TopAdsSchema>;

export const topIssues = (a: TopAdsAnswer): string[] => {
  const texts = a.ads.flatMap((x) => [x.why, x.keep, x.change]);
  return [...secretsIn(texts), ...provenIn(texts)];
};

/** What is saved. Claude's choice, in the order the signals give. */
export function checkedTop(answer: TopAdsAnswer, o: { audience: Pick<For, "name">; candidates: TopCandidate[]; looked: TopAds["looked"]; words: string[] }): TopAds {
  const a = withoutTags(answer);
  const messages = o.candidates.map((c) => c.message);
  const chosen = real(a.ads.map((x) => x.ad), messages).flatMap((n): Omit<TopAd, "n">[] => {
    const x = a.ads.find((y) => y.ad === n)!;
    const c = o.candidates[n - 1]!;
    return [{
      message: c.message, english: x.english, site: c.site, watch: c.watch, in_ages: c.in_ages,
      why: allowed(x.why) ? x.why : "", keep: allowed(x.keep) ? x.keep : "", change: allowed(x.change) ? x.change : "",
      look: c.look,
    }];
  });
  // Candidates are numbered by their signals, so the number is the order.
  chosen.sort((x, y) => x.message.n - y.message.n);
  const taken = new Map<string, number>();
  const turns = chosen.map((x) => {
    const turn = (taken.get(x.message.competitor_id) ?? 0) + 1;
    taken.set(x.message.competitor_id, turn);
    return { x, turn };
  }).filter((t) => t.turn <= PER_ADVERTISER);
  const shown = new Set([...turns].sort((a, b) => a.turn - b.turn).slice(0, TOP_SHOWN));
  const ads = turns.filter((t) => shown.has(t)).map(({ x }, i) => ({ ...x, n: i + 1, message: { ...x.message, n: i + 1 } }));
  return { audience: o.audience.name, ads, looked: o.looked, words: o.words, note: ads.length < 3 && allowed(a.note) ? a.note.trim() : "" };
}

/** Stands in for the analysis of a list that makes versions of one ad: that ad is all it builds on. */
export function analysisOfTop(top: TopAd, market: string): PlanAnalysis {
  const message = { ...top.message, n: 1 };
  return {
    summary: "",
    read: {
      competitors: 1, ads: message.ads, in_market: message.countries.includes(market) ? message.ads : 0, without_text: 0, hooks: 0,
      from: message.first_started, to: message.last_started, by_hand: 0,
    },
    silent: [], messages: [message], sources: [], videos: [],
    patterns: top.keep ? [{ pattern: top.keep, concluded: top.why, confidence: confidenceCap([message]), messages: [1], sources: [] }] : [],
    copied: [], gaps: [], campaigns: [], first: 1, first_reason: "",
    unchecked: ["What the advertiser spends, and how many people click or install: none of it is public.", "The whole video: the app reads the text of the ad and the description of the video, not its sound."],
  };
}
