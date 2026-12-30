import { z } from "zod";
import { containsPhrase } from "../caption";
import { confidenceCap, lower, messageFacts, messageSignals } from "./messages";
import { allowed, clean, country, DATA_ONLY, JUDGE_RULES, numbers, PLAN_RULES, type PlanBrand, productPart, real, secretsIn, withoutTags } from "./shared";
import { type AdMessage, type AdPlan, hasMoney, type PlanAnalysis, planBudget, type PlanSource } from "./types";

export const PLAN_FORMATS = ["screen recording", "UGC video", "AI video", "animation", "talking head", "image", "carousel"] as const;
const MAX_AD_SETS = 3;
const MAX_SOURCES = 40;

// ---------------------------------------------------------------------------------------------
// Web research
// ---------------------------------------------------------------------------------------------

export const planResearchSystem = (b: PlanBrand) => `You research advertising of products that compete with ${b.name}. Report only what you found on a page, with its address. Say plainly when a page didn't open or a number wasn't there. Don't go around logins or CAPTCHAs.

${productPart(b)}

${DATA_ONLY}`;

export const planResearchRequest = (o: { market: string; audience: string; competitors: string[] }) => `We plan ads in ${country(o.market)} for: ${o.audience}

Our known competitors: ${o.competitors.join(", ") || "(none yet)"}

Find:
1. Videos on TikTok, Instagram or YouTube by these competitors, or by creators about them, that many people watched. Give the address of the video itself, what happens in the first seconds, and the number of views only if the page shows it.
2. What is publicly known about their ads in ${country(o.market)}: which messages and formats they use.
3. Direct competitors missing from the list above: name, own website, and what they have in common with us.

Finish with a list of what you couldn't open or find.`;

// ---------------------------------------------------------------------------------------------
// Analysis and campaigns
// ---------------------------------------------------------------------------------------------

export const planSystem = (b: PlanBrand) => `You are the performance marketing partner of ${b.name}. You read what competitors advertise, work out what seems to work for them, and turn it into campaigns for us.

${productPart(b)}

How to judge competitors' ads:
${JUDGE_RULES}

How to write:
${PLAN_RULES}

${DATA_ONLY}`;

/**
 * Two answers in one conversation: Claude's API refuses all of it as one format ("the compiled grammar is
 * too large", tried 2026-12-29). It also means that the campaigns build on checked findings.
 */
export const PlanFindingsSchema = z.object({
  messages: z.array(
    z.object({
      n: z.number().int().describe("Number of the message"),
      angle: z.string().describe("The idea it plays on, at most 8 words"),
      offer: z.string().describe("Concrete offer in the text, e.g. a trial or a discount; empty if none"),
    }),
  ).describe("One entry for every message"),
  videos: z.array(
    z.object({
      source: z.number().int().describe("Number of the web page"),
      what: z.string().describe("Whose video, and what happens in it, at most 25 words"),
      views: z.string().describe("Number of views exactly as the notes give it; empty if they don't"),
    }),
  ).describe("Organic videos from the notes whose own page is among the web pages, the most watched first; at most 6. A video somebody only talks about doesn't count; empty if there are none"),
  patterns: z.array(
    z.object({
      pattern: z.string().describe("The pattern in one sentence, at most 20 words"),
      concluded: z.string().describe("What we conclude from it and why, at most 45 words. No counts or dates: the numbers are printed next to it"),
      confidence: z.enum(["high", "medium", "low"]),
      messages: numbers("Numbers of the messages behind it, the strongest first"),
      sources: numbers("Numbers of the web pages behind it; empty if none"),
    }),
  ).describe("The 5 strongest patterns, the strongest first. Fewer if the material doesn't show 5"),
  copied: z.array(z.object({ point: z.string().describe("At most 25 words"), messages: numbers("Numbers of messages by at least two competitors") })).describe("What everyone does, so that it no longer stands out; at most 5"),
  gaps: z.array(z.object({ gap: z.string().describe("At most 20 words"), why: z.string().describe("Why our product can own it, from the product facts, at most 35 words") })).describe("What nobody in the material says; at most 4"),
  missed: z.array(z.object({ name: z.string(), website: z.string().describe("Own domain; empty if the notes don't give one"), reason: z.string().describe("At most 20 words") })).describe("Direct competitors from the notes that aren't in our list; at most 6"),
  unchecked: z.array(z.string().describe("One plain sentence")).describe("What the notes say couldn't be opened or found, as far as it matters for the plan; at most 6. We list ourselves what is missing in the ad library, so nothing about ad libraries, spend or results"),
});
export const PlanCampaignsSchema = z.object({
  summary: z.string().describe("Half a page at most: 4 to 7 short sentences for a busy founder. What competitors do, what seems to work, and what we should run first"),
  campaigns: z.array(
    z.object({
      name: z.string().describe("Short working title, at most 6 words"),
      audience: z.string().describe("Who sees it, and in which moment of their day"),
      angle: z.string().describe("At most 25 words"),
      main_message: z.string().describe("The one thing people should remember, as we'd say it in the ad; at most 15 words"),
      formats: z.array(z.enum(PLAN_FORMATS)),
      evidence: z.string().describe("Which competitor signals speak for it, at most 45 words. No spend, clicks or costs"),
      messages: numbers("Numbers of the messages behind it"),
      sources: numbers("Numbers of the web pages behind it; empty if none"),
      why_us: z.string().describe("Why it suits our product, at most 35 words"),
      ad_sets: z.array(
        z.object({ name: z.string().describe("At most 5 words"), idea: z.string().describe("What is different about this one, at most 20 words"), share: z.number().int().describe("Percent of the budget") }),
      ).describe(`1 to ${MAX_AD_SETS} ad sets. Few: a small budget split many ways teaches nothing`),
      stop_if: z.string().describe("The result that makes us stop, with a number we can measure in our own ads within this budget"),
      scale_if: z.string().describe("The result that makes us spend more, with a number we can measure in our own ads"),
    }),
  ).describe("Exactly 3 different campaigns, the best first"),
  first: z.number().int().describe("Number of the campaign to run first, 1 to 3"),
  first_reason: z.string().describe("Why this one first, at most 35 words"),
});
export type PlanFindingsAnswer = z.infer<typeof PlanFindingsSchema>;
export type PlanCampaignsAnswer = z.infer<typeof PlanCampaignsSchema>;

const money = (n: number, currency: string) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency}`;

/** What a plan says about the ads we want. A list of ads has no budget yet. */
export type PlanBrief = Pick<AdPlan, "market" | "audience" | "age_min" | "age_max" | "daily_budget" | "currency" | "days" | "earlier_results" | "notes">;

/** 18 to 65 is what nobody has narrowed down, not a wish for ads about every age. */
export const ages = (p: Pick<AdPlan, "age_min" | "age_max">) => (p.age_min === 18 && p.age_max === 65 ? "adults only" : `aged ${p.age_min} to ${p.age_max}`);

export const briefPart = (input: PlanBrief) => `<our_plan>
Country: ${country(input.market)}
Audience: ${clean(input.audience)}, ${ages(input)}
${hasMoney(input) ? `Test budget: ${money(input.daily_budget, input.currency)} a day for ${input.days} days, ${money(planBudget(input), input.currency)} in total\n` : ""}Results so far: ${clean(input.earlier_results) || "none"}
${input.notes ? `Notes: ${clean(input.notes)}` : ""}
</our_plan>`;

export const messagesPart = (messages: AdMessage[]) => `<messages>
${messages.map((m) => `<message number="${m.n}" competitor="${clean(m.competitor).replace(/"/g, "")}" platform="${m.platform}" facts="${messageFacts(m)}">${m.hook ? `\nOpening: ${clean(m.hook)}` : ""}\n${clean(m.text)}${m.cta ? `\nButton: ${clean(m.cta)}` : ""}\n</message>`).join("\n") || "(no ads)"}
</messages>`;

export function planRequest(o: { input: PlanBrief; messages: AdMessage[]; silent: string[]; partial: string[]; notes: string; sources: PlanSource[]; competitors: string[] }): string {
  return `${briefPart(o.input)}

Competitors we follow: ${o.competitors.join(", ") || "(none)"}
${o.silent.length ? `No ads found in the library for: ${o.silent.join(", ")}` : ""}
${o.partial.length ? `Only part of the ads could be read for: ${o.partial.join(", ")}` : ""}

Ads, grouped by message, with what the ad library shows. The opening of a video is only known where it's given:
${messagesPart(o.messages)}

Web pages found in the research:
<pages>
${o.sources.map((s) => `${s.n}. ${clean(s.title)} (${s.url})`).join("\n") || "(none)"}
</pages>

Research notes:
<notes>
${o.notes.replace(/<\/?(notes|messages|pages|our_plan)>/gi, " ").slice(0, 30_000) || "(none)"}
</notes>

Work out what these competitors do and what seems to work for them. The campaigns for our plan are the next step.`;
}

/** The second question. It repeats what a check left of the findings, so no campaign stands on a weaker one. */
export const campaignsRequest = (f: Pick<PlanAnalysis, "patterns" | "copied" | "gaps">) => `We checked your findings against the ads. This is what holds, with the confidence the evidence allows:
${f.patterns.map((p) => `- ${clean(p.pattern)} (confidence: ${p.confidence}; messages ${p.messages.join(", ") || "none"}; pages ${p.sources.join(", ") || "none"})`).join("\n") || "- (no pattern is strong enough)"}

What everyone does: ${f.copied.map((x) => clean(x.point)).join("; ") || "(nothing shared)"}
Gaps we could own: ${f.gaps.map((g) => clean(g.gap)).join("; ") || "(none found)"}

Now propose three campaigns for our plan and write the summary of everything. The summary must not claim more than this list.`;

/** Pages worth citing: social and store pages first. */
export function pickSources(found: { title: string; url: string }[]): PlanSource[] {
  const social = (u: string) => /(^|\.)(tiktok|instagram|youtube|facebook|apps\.apple)\.com$/i.test(new URL(u).hostname);
  const valid = found.filter((s) => /^https?:\/\//i.test(s.url) && URL.canParse(s.url));
  const byUrl = [...new Map(valid.map((s) => [s.url, s])).values()];
  return [...byUrl.filter((s) => social(s.url)), ...byUrl.filter((s) => !social(s.url))].slice(0, MAX_SOURCES).map((s, i) => ({ n: i + 1, title: clean(s.title).slice(0, 200) || s.url, url: s.url }));
}

/** Whole percents that add up to 100. */
export function evenShares(shares: number[]): number[] {
  const total = shares.reduce((a, b) => a + Math.max(b, 0), 0);
  const raw = shares.map((s) => (total > 0 ? (Math.max(s, 0) / total) * 100 : 100 / shares.length));
  const out = raw.map(Math.floor);
  const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest);
  for (let left = 100 - out.reduce((a, b) => a + b, 0), k = 0; left > 0; left--, k++) out[order[k % order.length]!.i]!++;
  return out;
}

export interface AnalysisContext {
  brand: PlanBrand;
  messages: AdMessage[];
  sources: PlanSource[];
  notes: string;
  read: PlanAnalysis["read"];
  silent: string[];
  /** What code knows couldn't be checked. */
  unchecked: string[];
}

/** What is wrong with an answer, in words Claude can act on. Empty = fine. */
export function findingsIssues(a: PlanFindingsAnswer, c: AnalysisContext): string[] {
  return [
    ...a.patterns.flatMap((p, i) => (real(p.messages, c.messages).length + real(p.sources, c.sources).length === 0 ? [`Pattern ${i + 1} names no message or page behind it.`] : [])),
    ...secretsIn([...a.patterns.flatMap((p) => [p.pattern, p.concluded]), ...a.copied.map((x) => x.point)]),
  ];
}

export function campaignIssues(a: PlanCampaignsAnswer, c: AnalysisContext): string[] {
  const issues: string[] = [];
  if (a.campaigns.length !== 3) issues.push(`Propose exactly 3 campaigns, not ${a.campaigns.length}.`);
  if (a.first < 1 || a.first > a.campaigns.length) issues.push("`first` must be the number of one of your campaigns.");
  a.campaigns.forEach((x, i) => {
    if (x.ad_sets.length < 1 || x.ad_sets.length > MAX_AD_SETS) issues.push(`Campaign ${i + 1} needs 1 to ${MAX_AD_SETS} ad sets.`);
    if (!/\d/.test(x.stop_if) || !/\d/.test(x.scale_if)) issues.push(`Campaign ${i + 1}: give stop_if and scale_if a number.`);
    if (c.messages.length && real(x.messages, c.messages).length + real(x.sources, c.sources).length === 0) issues.push(`Campaign ${i + 1} names no message or page behind it.`);
    for (const claim of c.brand.banned_claims) if (containsPhrase(x.main_message, claim)) issues.push(`Campaign ${i + 1}: the main message contains "${claim}", which we never say.`);
  });
  return [...issues, ...secretsIn([a.summary, ...a.campaigns.map((x) => x.evidence)])];
}

/** The page of one video, not a page that talks about it. */
const isVideoPage = (url: string) => /^https:\/\/([a-z]+\.)?(tiktok\.com\/@[^/]+\/video\/|instagram\.com\/([^/]+\/)?(reel|reels|p)\/|youtube\.com\/(watch|shorts\/)|youtu\.be\/|facebook\.com\/(watch|reel\/|[^/]+\/videos\/))/i.test(url);

/** Keeps what the material carries, and lowers a confidence that the evidence doesn't support. */
export function checkedFindings(answer: PlanFindingsAnswer, c: AnalysisContext): Pick<PlanAnalysis, "messages" | "videos" | "patterns" | "copied" | "gaps" | "unchecked"> {
  const a = withoutTags(answer);
  const watched = new Set<number>();
  const about = new Map(a.messages.map((m) => [m.n, m]));
  const messages = c.messages.map((m) => ({ ...m, angle: clean(about.get(m.n)?.angle ?? "").slice(0, 120), offer: clean(about.get(m.n)?.offer ?? "").slice(0, 160) }));
  const of = (ns: number[]) => real(ns, messages).map((n) => messages[n - 1]!);
  return {
    messages,
    videos: a.videos.filter((v) => c.sources.some((s) => s.n === v.source && isVideoPage(s.url)) && !watched.has(v.source) && watched.add(v.source)).slice(0, 6).map((v) => ({ ...v, views: v.views && c.notes.includes(v.views) ? v.views : "" })),
    patterns: a.patterns
      .map((p) => ({ ...p, messages: real(p.messages, messages), sources: real(p.sources, c.sources) }))
      .filter((p) => p.messages.length + p.sources.length > 0 && allowed(p.pattern) && allowed(p.concluded))
      .slice(0, 5)
      .map((p) => ({ ...p, confidence: lower(p.confidence, confidenceCap(of(p.messages))) })),
    // "Everyone" means more than one.
    copied: a.copied.map((x) => ({ ...x, messages: real(x.messages, messages) })).filter((x) => allowed(x.point) && new Set(of(x.messages).map((m) => m.competitor_id)).size > 1).slice(0, 5),
    gaps: a.gaps.slice(0, 4),
    unchecked: [...new Set([...c.unchecked, ...a.unchecked.map(clean).filter(Boolean).slice(0, 6)])],
  };
}

export function checkedAnalysis(findings: ReturnType<typeof checkedFindings>, answer: PlanCampaignsAnswer, c: AnalysisContext): PlanAnalysis {
  const a = withoutTags(answer);
  const campaigns = a.campaigns.slice(0, 3).map((x) => {
    const sets = x.ad_sets.slice(0, MAX_AD_SETS);
    const list = sets.length ? sets : [{ name: x.name, idea: x.angle, share: 100 }];
    const shares = evenShares(list.map((s) => s.share));
    return { ...x, messages: real(x.messages, findings.messages), sources: real(x.sources, c.sources), evidence: allowed(x.evidence) ? x.evidence : "", ad_sets: list.map((s, i) => ({ ...s, share: shares[i]! })) };
  });
  return { ...findings, summary: a.summary.trim(), read: c.read, silent: c.silent, sources: c.sources, campaigns, first: a.first >= 1 && a.first <= campaigns.length ? a.first : 1, first_reason: a.first_reason };
}

/** For a list of ads: what competitors do, without campaigns. */
export const withoutCampaigns = (findings: ReturnType<typeof checkedFindings>, c: Pick<AnalysisContext, "read" | "silent" | "sources">): PlanAnalysis => ({
  ...findings, summary: "", read: c.read, silent: c.silent, sources: c.sources, campaigns: [], first: 1, first_reason: "",
});

/** What stands next to a conclusion: facts counted by code. */
export const sawFor = (ns: number[], messages: AdMessage[]) =>
  ns.map((n) => messages[n - 1]).filter((m): m is AdMessage => !!m).map((m) => ({ message: m, facts: messageFacts(m), signals: messageSignals(m) }));

/** What no analysis of this kind can know. */
export function blindSpots(o: { market: string; covered: boolean; hooks: number; videos: number; withoutText: number; connected: boolean; library: boolean; partial: string[] }): string[] {
  return [
    "What competitors spend, how many people click or install, and what an install costs them: none of it is public.",
    !o.connected && (o.library ? "New ads on Facebook and Instagram: Meta isn't connected any more, so the ads are from the last refresh." : "Ads on Facebook and Instagram: Meta isn't connected, so only ads added by hand were read."),
    o.partial.length > 0 && `Older ads of ${o.partial.join(", ")}: there were too many to read them all, so only the newest are included.`,
    !o.covered && `Ads that only ran in ${country(o.market)}: Meta's library gives apps like this one only ads that reached the EU, the UK or Brazil in the past year. You can look at the rest on Meta's website.`,
    o.videos > 0 && (o.hooks === 0 ? "What happens in the videos: the library gives only the text next to them, and the first seconds decide." : `What happens in most videos: the opening is known for ${o.hooks} of them.`),
    o.withoutText > 0 && `${o.withoutText.toLocaleString("en-US")} ads have no text, so they were left out.`,
    "TikTok ads: TikTok has no library for apps like this one. Only ads added by hand were read.",
  ].filter((s): s is string => !!s);
}
