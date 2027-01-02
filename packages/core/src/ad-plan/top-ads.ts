import { z } from "zod";
import { peopleWithin } from "../ads/audience";
import type { AdQuery, FoundAd } from "../ads/providers";
import { normalName } from "../ads/match";
import { isSharedHost, websiteHost } from "../ads/input";
import type { AdsIdentity } from "../ads/types";
import { ages } from "./analysis";
import { confidenceCap, messageFacts, messageGroups, type PlanAd } from "./messages";
import { allowed, clean, DATA_ONLY, JUDGE_RULES, type PlanBrand, productPart, provenIn, real, secretsIn, withoutTags } from "./shared";
import type { AdMessage, AudienceIdea, PlanAnalysis, TopAd, TopAds, TopKind } from "./types";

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

type For = Pick<AudienceIdea, "name" | "who" | "age_min" | "age_max" | "message">;

// ---------------------------------------------------------------------------------------------
// What to search for
// ---------------------------------------------------------------------------------------------

/** How ads say that they were made with AI. The law in the EU asks for it; the words are up to them. */
const SAYS_AI = {
  en: ["made with AI", "created with AI", "generated with AI", "AI generated", "AI characters", "this video is AI"],
  de: ["mit KI erstellt", "KI generiert"],
  fr: ["créé avec l'IA", "généré par IA"],
  es: ["hecho con IA", "generado con IA"],
  pt: ["feito com IA", "gerado por IA"],
  pl: ["wygenerowane przez AI", "stworzone przez AI"],
} as const;
type Language = keyof typeof SAYS_AI;
const ABROAD = Object.keys(SAYS_AI).filter((l) => l !== "en") as Exclude<Language, "en">[];

const PRODUCTS = 10;
const TOPICS = 6;
const TOPICS_ABROAD = 2;
/** Meta answers with the newest ads first, so the year is searched in parts: older ads have shown that they last. */
const PARTS = [[0, 14], [15, 45], [46, 120], [121, 330]] as const;

export const TopWordsSchema = z.object({
  products: z.array(z.string()).describe(`${PRODUCTS} different phrases of 1 to 3 words`),
  topics: z.array(z.string()).describe(`${TOPICS} single words`),
  abroad: z.array(z.object({ language: z.enum(ABROAD), topics: z.array(z.string()) })).describe(`For each language ${TOPICS_ABROAD} of the topics, as people there say them`),
});
export type TopWords = z.infer<typeof TopWordsSchema>;

const audiencePart = (a: For) => `<audience name="${clean(a.name).replace(/"/g, "")}">
${clean(a.who)} They are ${ages(a)}.
What we want to tell them: ${clean(a.message)}
</audience>`;

export const topWordsSystem = `You find words for a search in an ad library. The search finds an ad only if it contains the words exactly, in its text, its picture or its speech. ${DATA_ONLY}`;
export const topWordsRequest = (b: PlanBrand, a: For) => `${productPart(b)}

${audiencePart(a)}

We want to find video ads of other apps and services for the same people or the same problem.
- products: ${PRODUCTS} phrases such ads really contain, in English, lower case: what the thing is called ("study app") or what it does ("block apps"). Short and common beats clever. Cover our kind of product, and other products these people use for the same wish. No brand names.
- topics: ${TOPICS} common words out of these people's everyday life or problem, in English ("exam", "homework").
- abroad: for each of ${ABROAD.join(", ")}, ${TOPICS_ABROAD} of the most common topics in that language.`;

/** Commas separate phrases in Meta's search. */
const phrase = (s: string) => clean(s.replace(/[,"']/g, " ")).toLowerCase().slice(0, 40).trim();
const each = (list: string[], count: number) => [...new Set(list.map(phrase))].filter((p) => p.length >= 2).slice(0, count);
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

export function topQueries(kind: TopKind, w: TopWords, now: Date): AdQuery[] {
  if (kind === "any") return each(w.products, PRODUCTS).flatMap((p) => PARTS.map(([to, from]) => ({ phrases: [p], from: daysBefore(now, from), to: daysBefore(now, to) })));
  const pairs = (language: Language, topics: string[]) => SAYS_AI[language].flatMap((says) => topics.map((t) => ({ phrases: [says, t] })));
  return [
    ...pairs("en", each(w.topics, TOPICS)),
    ...ABROAD.flatMap((l) => pairs(l, each(w.abroad.filter((x) => x.language === l).flatMap((x) => x.topics), TOPICS_ABROAD))),
  ];
}

/** For the line "Searched for". */
export const topWordsShown = (kind: TopKind, queries: AdQuery[]) => [...new Set(queries.map((q) => (kind === "any" ? q.phrases[0]! : q.phrases[1]!)))];

// ---------------------------------------------------------------------------------------------
// Candidates: everything found, counted and put in order by code
// ---------------------------------------------------------------------------------------------

export interface TopCandidate {
  message: AdMessage;
  site: string;
  watch: string;
  in_ages: number | null;
  /** Sentences of its text about AI, as they stand there. */
  ai_lines: string[];
  /** Words that say it's made with AI and that Meta found somewhere in the ad. */
  ai_found: string[];
}

const ABOUT_AI = /(^|[^\p{L}])(AI|KI|IA|A\.I\.|artificial intelligence|künstliche\w* intelligenz|intelligence artificielle|inteligencia artificial|inteligência artificial|sztuczn\w* inteligencj\w*)(?![\p{L}])/iu;
const LINE_CHARS = 220;
function linesAboutAi(texts: string[]): string[] {
  const lines = texts.flatMap((t) => t.split(/\n+|(?<=[.!?])\s+/)).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => ABOUT_AI.test(s));
  return [...new Set(lines)].slice(0, 5).map((s) => s.slice(0, LINE_CHARS));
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
const forThem = (m: AdMessage, inAges: number | null) => inAges === null || (inAges > 0 && inAges >= LEAST_SHARE * peopleWithin(m.people!, 13, 65));
/** Too young and too small to say anything. */
const shows = (m: AdMessage, inAges: number | null) => (m.longest_days ?? 0) >= 14 || (inAges ?? 0) >= 1000;

export function topCandidates(o: {
  kind: TopKind;
  audience: Pick<AudienceIdea, "age_min" | "age_max">;
  found: FoundAd[];
  /** Ads of our competitors, read every day. */
  saved: PlanAd[];
  competitors: { id: string; name: string }[];
  pages: Pick<AdsIdentity, "competitor_id" | "external_id">[];
  /** Ids of found ads that are running, for the advertisers we asked about. */
  running?: { pages: Set<string>; ads: Set<string> };
  now: Date;
}): { candidates: TopCandidate[]; looked: TopAds["looked"]; pages: string[] } {
  const owner = new Map(o.pages.map((p) => [p.external_id, p.competitor_id]));
  const names = new Map(o.competitors.map((c) => [c.id, c.name]));
  const byId = new Map(o.found.map((f) => [f.ad.external_id, f]));
  const saved = o.kind === "any" ? o.saved.filter((a) => a.format === "video") : o.saved.filter((a) => a.external_id && byId.has(a.external_id));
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
  const { groups } = messageGroups(all, [...names].map(([id, name]) => ({ id, name })));
  const from = (a: PlanAd) => (a.external_id ? byId.get(a.external_id) : undefined);
  const { age_min, age_max } = o.audience;

  const list = groups.map(({ message, ads }) => {
    const counted = Object.keys(message.people ?? {}).length > 0;
    const in_ages = counted ? peopleWithin(message.people!, age_min, age_max) : null;
    // One of a kind is enough to watch: the one most people of these ages saw.
    const best = [...ads].sort((a, b) => peopleWithin(b.reach_by_age, age_min, age_max) - peopleWithin(a.reach_by_age, age_min, age_max))[0]!;
    const first = message.examples.find((e) => e.id === best.id) ?? messageGroups([best], [{ id: best.competitor_id, name: message.competitor }]).groups[0]!.message.examples[0]!;
    const found = ads.map(from).filter((f): f is FoundAd => !!f);
    return {
      message: { ...message, examples: [first, ...message.examples.filter((e) => e.id !== first.id)].slice(0, 3) },
      site: found.flatMap((f) => f.ad.link_captions).map((c) => websiteHost(c)).find((h) => h && !isSharedHost(h) && !COUNTS_CLICKS.test(h)) ?? "",
      watch: first.url,
      in_ages,
      ai_lines: o.kind === "ai" ? linesAboutAi(ads.flatMap((a) => [...a.bodies, ...a.link_titles, ...(from(a)?.ad.link_descriptions ?? [])])) : [],
      ai_found: o.kind === "ai" ? [...new Set(found.flatMap((f) => f.queries.map((q) => q.phrases[0]!)))] : [],
    };
  });
  const ordered = list
    .filter((c) => c.watch && forThem(c.message, c.in_ages) && (o.kind === "ai" || shows(c.message, c.in_ages)))
    .sort((a, b) => rank(b.message, b.in_ages) - rank(a.message, a.in_ages) || a.watch.localeCompare(b.watch));
  const taken = new Map<string, number>();
  const candidates = ordered.filter((c) => {
    const n = (taken.get(c.message.competitor_id) ?? 0) + 1;
    taken.set(c.message.competitor_id, n);
    return n <= CANDIDATES_EACH;
  }).slice(0, CANDIDATES).map((c, i) => ({ ...c, message: { ...c.message, n: i + 1 } }));
  return {
    candidates,
    looked: { ads: all.length, advertisers: new Set(all.map((a) => a.competitor_id)).size },
    pages: [...new Set(candidates.map((c) => pageOf.get(c.message.competitor_id)).filter((p): p is string => !!p))],
  };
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
${clean(m.text)}${c.ai_lines.length ? `\nWhat its text says about AI: ${c.ai_lines.map((l) => `"${clean(l)}"`).join(" ")}` : ""}${c.ai_found.length ? `\nWords found somewhere in the ad (text, picture or speech): ${c.ai_found.map((w) => `"${w}"`).join(", ")}` : ""}
</ad>`;
};

export const topRequest = (o: { kind: TopKind; audience: For; candidates: TopCandidate[] }) => `${audiencePart(o.audience)}

Video ads out of Meta's ad library, those with the strongest signals first. We only have their text, not the videos:
${o.candidates.map((c) => candidatePart(c, o.audience)).join("\n")}

Choose up to ${TOP_SHOWN * 2} that could be a model for our own ad to these people. An ad fits if it is for an app, a tool or a service that helps similar people with a similar wish or problem, and its idea would also work for our product. Leave out everything else, however large: stories, shops, events, agencies, jobs, music, ads for business customers. Fewer good ones are better than a full list.${o.kind === "ai" ? `

We want ads that were themselves made with AI: their video, people or voices. Many of these words only describe a product with AI in it, and that doesn't count.
- ai "says": the text of the ad says so about the ad itself. Copy that sentence into quote.
- ai "maybe": the text doesn't say so, but the words were found in the ad and nothing suggests that they describe the product.
- ai "no": the words describe the product or something else. Leave these ads out.` : `
Set ai to "no" and leave quote empty.`}`;

export const TopAdsSchema = z.object({
  ads: z.array(z.object({
    ad: z.number().int().describe("Its number"),
    english: z.string().describe("Only if its text isn't in English: what it says, in English, at most 45 words. Otherwise empty"),
    why: z.string().describe("What suggests that it works for these people, at most 30 words. Only from the facts and the text. No spend, clicks or costs"),
    keep: z.string().describe("What we can take over from it: the situation it opens with, the order it tells things in, its tone. At most 35 words. Only what the text shows: don't describe pictures you can't see"),
    change: z.string().describe("What has to be ours instead, at most 25 words"),
    ai: z.enum(["says", "maybe", "no"]),
    quote: z.string().describe("Only for says: the sentence, word for word"),
  })),
  note: z.string().describe("If fewer than 3 ads fit: why, in one short sentence. Otherwise empty"),
});
export type TopAdsAnswer = z.infer<typeof TopAdsSchema>;

export const topIssues = (a: TopAdsAnswer): string[] => {
  const texts = a.ads.flatMap((x) => [x.why, x.keep, x.change]);
  return [...secretsIn(texts), ...provenIn(texts)];
};

/** Without punctuation and emoji, which Claude tends to tidy up. */
const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const sentenceOf = (quote: string, lines: string[]) => {
  const q = bare(quote);
  return q.length < 8 ? undefined : lines.find((l) => bare(l).includes(q) || (bare(l).length >= 8 && q.includes(bare(l))));
};

/** What is saved. Claude's choice, in the order the signals give; a claim about AI only with its proof. */
export function checkedTop(answer: TopAdsAnswer, o: { kind: TopKind; audience: Pick<For, "name">; candidates: TopCandidate[]; looked: TopAds["looked"]; words: string[] }): TopAds {
  const a = withoutTags(answer);
  const messages = o.candidates.map((c) => c.message);
  const chosen = real(a.ads.map((x) => x.ad), messages).flatMap((n): Omit<TopAd, "n">[] => {
    const x = a.ads.find((y) => y.ad === n)!;
    const c = o.candidates[n - 1]!;
    const quote = sentenceOf(x.quote, c.ai_lines);
    // A sentence that isn't there proves nothing, but the words Meta found are still a hint.
    const ai = o.kind === "any" || x.ai === "no" ? null : quote && x.ai === "says" ? "says" : c.ai_found.length ? "maybe" : null;
    if (o.kind === "ai" && !ai) return [];
    return [{
      message: c.message, english: x.english, site: c.site, watch: c.watch, in_ages: c.in_ages,
      why: allowed(x.why) ? x.why : "", keep: allowed(x.keep) ? x.keep : "", change: allowed(x.change) ? x.change : "",
      ai, ai_words: ai === "says" ? quote! : ai === "maybe" ? c.ai_found[0]! : "",
    }];
  });
  // Candidates are numbered by their signals, so the number is the order.
  chosen.sort((x, y) => Number(y.ai === "says") - Number(x.ai === "says") || x.message.n - y.message.n);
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
    unchecked: ["What the advertiser spends, and how many people click or install: none of it is public.", "The video itself: the app reads the text of the ad and what you wrote about the video."],
  };
}
