import { z } from "zod";
import { chosenWords, type CompetitorAudience, peopleWords, shareWithin } from "../ads/audience";
import { normalName } from "../ads/match";
import { messagesPart } from "./analysis";
import { BASIS_CAP } from "./ideas";
import type { AudienceTerms } from "./interests";
import { confidenceCap, lower } from "./messages";
import { wordIssues } from "./scripts";
import { allowed, clean, DATA_ONLY, JUDGE_RULES, numbers, PLAN_RULES, type PlanBrand, productPart, provenIn, real, secretsIn, withoutTags } from "./shared";
import type { AdMessage, AppUsers, AudienceIdea, AudienceIdeas, SpeaksTo } from "./types";
import { usersPart } from "./users";

/**
 * "Suggest audiences": whom competitors' ads speak to, and who ours could be for. What competitors chose
 * in Meta and whom their ads reached is counted by code; Claude reads the words of the ads, and what
 * reviewers say about themselves (users.ts). The interests come from Meta's list afterwards (interests.ts).
 */

const MIN_IDEAS = 3;
const MAX_AUDIENCES = 4;
const MAX_CITED = 3;
const MAX_GROUPS = 4;
const MAX_USER_TRAITS = 4;
const MAX_TERMS = 8;
const NAME_CHARS = 60;
const WHO_CHARS = 300;

/** The edges of Meta's age groups, so that shares can be counted. 65 stands for "65 and older". */
const FROM = ["18", "25", "35", "45", "55"] as const;
const TO = ["24", "34", "44", "54", "65"] as const;

export type OurAudience = { name: string; description: string; pains: string[] };

export const audiencesSystem = (b: PlanBrand) => `You are the media planner of ${b.name}. You read whom competitors' ads speak to, and suggest which groups of people our own ads should be for.

${productPart(b)}

How to judge competitors' ads:
${JUDGE_RULES}

How to choose people:
- Describe them by their situation, the moment and what they want to get done. Age alone is not an audience.
- Adults only. Where competitors' ads reached people under 18, leave those people out.
- Never choose or describe people by health, illness, religion, origin, politics, sexuality, money troubles or anything else that private.
- Don't suggest an audience by gender. If most people reached were women or men, that can shape the pictures of an ad, not who may see it.
- Only people our product really helps, going by the product facts.
- Which interests and customer lists competitors picked isn't public. Never claim to know it.
- What reviewers say about themselves is the best hint who really uses such apps. Few people write reviews, so call it a hint and not a share of all users.

How to write:
${PLAN_RULES}

${DATA_ONLY}`;

export function audiencesRequest(o: { messages: AdMessage[]; competitors: CompetitorAudience[]; ours: OurAudience[]; users?: AppUsers[] }): string {
  const lines = o.competitors.map((c, i) => {
    const facts = [
      c.ages.length > 0 && `chose ages: ${chosenWords(c.ages)}`,
      c.genders.length > 0 && `chose gender: ${chosenWords(c.genders)}`,
      c.reached && `reached: ${peopleWords(c.reached)}`,
    ].filter(Boolean);
    return `${i + 1}. ${clean(c.competitor)}: ${facts.join("; ") || "nothing known"}`;
  });
  return `Competitors, with what the ad library says about the people:
${lines.join("\n") || "(none)"}

Their ads, grouped by message:
${messagesPart(o.messages)}

What people say about themselves in App Store reviews of these and similar apps:
${usersPart(o.users ?? []) || "(no reviews that say anything)"}

Audiences we already write for:
${o.ours.map((a) => `- ${clean(a.name)}${a.description ? `: ${clean(a.description)}` : ""}${a.pains.length ? ` They struggle with: ${a.pains.map(clean).join("; ")}` : ""}`).join("\n") || "(none yet)"}

First say whom each competitor's ads speak to, going by their words. Then suggest ${MIN_IDEAS} to ${MAX_AUDIENCES} audiences for our ads, the best fit first. They should differ from each other in situation or moment, not only in age. If one of ours is the right one, include it and make it sharper instead of inventing another. One may be a group that no competitor speaks to.`;
}

export const AudienceIdeasSchema = z.object({
  summary: z.string().describe("For a busy founder, 2 to 4 short sentences: whom competitors speak to, and whom we should start with and why"),
  speaks_to: z.array(
    z.object({
      competitor: z.number().int().describe("Number of the competitor"),
      groups: z.array(
        z.object({
          who: z.string().describe("Whom the ads speak to, at most 12 words, e.g. people who scroll in bed at night"),
          messages: numbers(`Numbers of this competitor's messages that show it, at most ${MAX_CITED}, the clearest first`),
        }),
      ).describe(`At most ${MAX_GROUPS}, the most common first. Only groups the words really address`),
    }),
  ).describe("One entry for every competitor with ads"),
  audiences: z.array(
    z.object({
      name: z.string().describe("At most 5 words"),
      who: z.string().describe("Who they are, their situation and the moment our ad should catch, at most 35 words"),
      age_from: z.enum(FROM),
      age_to: z.enum(TO).describe("65 stands for 65 and older"),
      message: z.string().describe("The one thing our ad should tell them, in our own words, at most 15 words"),
      why_us: z.string().describe("Why our product suits them, from the product facts, at most 35 words"),
      basis: z.enum(["same", "close", "gap"]).describe("same: competitors' ads speak to these people. close: to similar people or a similar moment. gap: none of the ads we read does"),
      evidence: z.string().describe("What competitors' ads suggest about these people, at most 35 words. For a gap, whom they speak to instead. No reach numbers: those are printed next to it. No spend, clicks or costs"),
      messages: numbers(`Numbers of the messages that speak to these or similar people, at most ${MAX_CITED}, the strongest first. For a gap, empty`),
      users: numbers(`Numbers of what reviewers say that shows such people use similar apps, at most ${MAX_USER_TRAITS}, the strongest first; empty if nothing does`),
      interests: z.array(z.string()).describe(`5 to ${MAX_TERMS} things these people follow or spend time on, to look up in Meta's list of interests: subjects, activities, well-known media, brands or kinds of software. Each a common name of 1 to 3 words, e.g. Medical school, Online learning, Podcasts. Nothing private such as health, religion or politics`),
      ours: z.string().describe("Exact name of the audience of ours it makes sharper; empty if it's a new one"),
    }),
  ).describe("The best fit first"),
});
export type AudienceIdeasAnswer = z.infer<typeof AudienceIdeasSchema>;

export interface AudiencesContext {
  brand: PlanBrand;
  messages: AdMessage[];
  competitors: CompetitorAudience[];
  ours: OurAudience[];
  users?: AppUsers[];
}

const ofCompetitor = (ns: number[], c: CompetitorAudience | undefined, messages: AdMessage[]) =>
  real(ns, messages).filter((n) => messages.find((m) => m.n === n)!.competitor_id === c?.competitor_id).slice(0, MAX_CITED);

export function audiencesIssues(a: AudienceIdeasAnswer, c: AudiencesContext): string[] {
  const issues: string[] = [];
  const said = c.messages.map((m) => `${m.hook} ${m.text}`);
  if (a.audiences.length < MIN_IDEAS || a.audiences.length > MAX_AUDIENCES) issues.push(`Send ${MIN_IDEAS} to ${MAX_AUDIENCES} audiences, not ${a.audiences.length}.`);
  if (new Set(a.audiences.map((x) => normalName(x.name))).size < a.audiences.length) issues.push("Two audiences have the same name.");
  for (const s of a.speaks_to) {
    const who = c.competitors[s.competitor - 1];
    if (!who) issues.push(`There is no competitor number ${s.competitor}.`);
    else for (const g of s.groups) if (ofCompetitor(g.messages, who, c.messages).length === 0) issues.push(`${who.competitor}, "${g.who}": no message of this competitor shows it.`);
  }
  for (const x of a.audiences) {
    const at = `Audience "${x.name}"`;
    if (Number(x.age_from) > Number(x.age_to)) issues.push(`${at}: the youngest age is higher than the oldest.`);
    if (x.name.length > NAME_CHARS) issues.push(`${at}: the name is too long.`);
    if (x.who.length > WHO_CHARS) issues.push(`${at}: describe the people in at most 35 words.`);
    if (x.basis !== "gap" && real(x.messages, c.messages).length === 0) issues.push(`${at}: names no competitor message behind it, so it's a gap.`);
    issues.push(...wordIssues([{ where: at, text: x.message }], { brand: c.brand, ads: said }), ...[...secretsIn([x.evidence, x.why_us]), ...provenIn([x.evidence, x.why_us])].map((t) => `${at}: ${t}`));
  }
  return [...issues, ...secretsIn([a.summary]), ...provenIn([a.summary])];
}

/** What is saved: only messages that exist, a strength the ads allow, and shares counted by code. */
export function checkedAudiences(answer: AudienceIdeasAnswer, c: AudiencesContext): AudienceIdeas {
  const a = withoutTags(answer);
  const traits = (c.users ?? []).flatMap((u) => u.traits);
  const speaks: SpeaksTo[] = c.competitors.flatMap((who, i) => {
    const groups = a.speaks_to
      .filter((s) => s.competitor === i + 1)
      .flatMap((s) => s.groups)
      .map((g) => ({ who: g.who, messages: ofCompetitor(g.messages, who, c.messages) }))
      .filter((g) => g.messages.length > 0)
      .slice(0, MAX_GROUPS);
    return groups.length ? [{ competitor_id: who.competitor_id, competitor: who.competitor, groups }] : [];
  });
  const audiences = a.audiences
    .filter((x) => Number(x.age_from) <= Number(x.age_to))
    .slice(0, MAX_AUDIENCES)
    .map((x, i): AudienceIdea => {
      const messages = x.basis === "gap" ? [] : real(x.messages, c.messages).slice(0, MAX_CITED);
      const basis = messages.length ? x.basis : "gap";
      const [from, to] = [Number(x.age_from), Number(x.age_to)];
      return {
        n: i + 1,
        name: x.name.slice(0, NAME_CHARS),
        who: x.who.slice(0, WHO_CHARS),
        age_min: from,
        age_max: to,
        message: x.message,
        why_us: allowed(x.why_us) ? x.why_us : "",
        evidence: allowed(x.evidence) ? x.evidence : "",
        basis,
        signal: lower(BASIS_CAP[basis], confidenceCap(messages.map((n) => c.messages.find((m) => m.n === n)!))),
        messages,
        users: real(x.users, traits).slice(0, MAX_USER_TRAITS),
        // Of the adults: people under 18 aren't part of any audience here. Everybody is no finding.
        reached: from === 18 && to === 65 ? [] : c.competitors.flatMap((who) => {
          const adults = who.reached ? shareWithin(who.reached, 18, 65) : 0;
          return who.reached && adults > 0 ? [{ competitor_id: who.competitor_id, competitor: who.competitor, share: shareWithin(who.reached, from, to) / adults }] : [];
        }),
        ours: (x.ours.trim() && c.ours.find((o) => normalName(o.name) === normalName(x.ours))?.name) || null,
        issues: wordIssues([{ where: "What to tell them", text: x.message }], { brand: c.brand, ads: c.messages.map((m) => `${m.hook} ${m.text}`) }),
      };
    });
  // Only the messages somebody points to are kept, numbered anew.
  const used = [...new Set([...audiences.flatMap((x) => x.messages), ...speaks.flatMap((s) => s.groups.flatMap((g) => g.messages))])].sort((x, y) => x - y);
  const renumber = (ns: number[]) => ns.map((n) => used.indexOf(n) + 1);
  return {
    summary: allowed(a.summary) ? a.summary.trim() : "",
    speaks_to: speaks.map((s) => ({ ...s, groups: s.groups.map((g) => ({ ...g, messages: renumber(g.messages) })) })),
    users: c.users ?? [],
    audiences: audiences.map((x) => ({ ...x, messages: renumber(x.messages) })),
    messages: used.map((n, i) => ({ ...c.messages.find((m) => m.n === n)!, n: i + 1 })),
    read: { competitors: c.competitors.length, messages: c.messages.length },
  };
}

/** The words to look up in Meta's list, by the number each saved audience has. */
export function termsOf(answer: AudienceIdeasAnswer, saved: AudienceIdea[]): AudienceTerms[] {
  return saved.map((a) => ({ n: a.n, name: a.name, who: a.who, terms: (answer.audiences.find((x) => x.name.slice(0, NAME_CHARS) === a.name)?.interests ?? []).slice(0, MAX_TERMS) }));
}

/** The words a list of ads is started with. */
export const audienceText = (a: Pick<AudienceIdea, "name" | "who">) => `${a.name}: ${a.who}`.slice(0, 500);
