import { z } from "zod";
import { briefPart, messagesPart, type PlanBrief } from "./analysis";
import { confidenceCap, lower } from "./messages";
import { BriefSchema, copyIssues, CopySchema, HOOK_SECONDS, MAX_SECONDS, MIN_SECONDS, partIssues, sceneIssues, SceneSchema, VIDEO_RULES, wordIssues } from "./scripts";
import { allowed, clean, DATA_ONLY, JUDGE_RULES, numbers, PLAN_RULES, type PlanBrand, productPart, provenIn, real, secretsIn, withoutTags } from "./shared";
import { type AdIdea, type Confidence, IDEA_KINDS, type IdeaBasis, type IdeaKind, type PlanAnalysis, type TopAdRef } from "./types";

/** "Suggest ads": the competitors' ads that fit us best, each turned into one script of our own. */

export const IDEAS_PER_RUN = 6;
export const VARIATIONS = 3;
/** A list stays readable, and one ad set can't test more than a handful anyway. */
export const MAX_IDEAS = 24;
export const MAX_PICKED = 6;
/** At least this many of each kind in a fresh list. */
const PER_KIND = 2;
/** The strongest few say more than a long list. */
const MAX_MESSAGES = 3;
/** Strong ads of a rival say little about an idea that rival doesn't use. */
export const BASIS_CAP: Record<IdeaBasis, Confidence> = { same: "high", close: "medium", gap: "low" };
/** An analysis this young is used again: competitors' ads don't change overnight. */
export const REUSE_DAYS = 7;

const KIND_WORDS = Object.keys(IDEA_KINDS) as IdeaKind[];

export const ideasSystem = (b: PlanBrand) => `You are the creative lead for the video ads of ${b.name}. You read what competitors advertise, choose the ideas that fit our product best, and write one script of our own for each.

${productPart(b)}

How to judge competitors' ads:
${JUDGE_RULES}

How to write:
${PLAN_RULES}
${VIDEO_RULES}

${DATA_ONLY}`;

type IdeasInput = {
  input: PlanBrief;
  analysis: Pick<PlanAnalysis, "messages" | "patterns" | "copied" | "gaps">;
  /** What our customers struggle with, from the Audiences page. */
  pains: string[];
  /** Ads suggested before, so they don't come again. */
  earlier: Pick<AdIdea, "title" | "idea">[];
  cta: string;
};

const material = (o: IdeasInput) => `${briefPart(o.input)}

What competitors do, already checked against their ads:
${o.analysis.patterns.map((p) => `- ${clean(p.pattern)} ${clean(p.concluded)} (confidence: ${p.confidence}; messages ${p.messages.join(", ") || "none"})`).join("\n") || "- (no pattern is strong enough)"}
What everyone does: ${o.analysis.copied.map((x) => clean(x.point)).join("; ") || "(nothing shared)"}
Gaps we could own: ${o.analysis.gaps.map((g) => `${clean(g.gap)} ${clean(g.why)}`).join("; ") || "(none found)"}

Their ads, grouped by message, with what the ad library shows:
${messagesPart(o.analysis.messages)}

What our customers struggle with:
${o.pains.map((p) => `- ${clean(p)}`).join("\n") || "(not written down)"}

Our usual call to action, written for posts, so keep the offer but fit it to an ad with a button: ${clean(o.cta) || "Download the app"}`;

const HOW = `For each ad:
- One script of ${MIN_SECONDS} to ${MAX_SECONDS} seconds, from second 0 without gaps. The first scene is the opening: seconds 0 to ${HOOK_SECONDS}, and it has to stop people. The call to action is in the last scene only.
- kind "ai": pictures from a text-to-video tool, with a narrator, an animation or everyday scenes. Add a prompt for every scene that needs a picture.
- kind "ugc": a real creator films it on a phone. Add a short filming brief.
- The text that stands next to the ad.`;

export const ideasRequest = (o: IdeasInput) => `${material(o)}

${o.earlier.length ? `Suggested before. Bring something different:\n${o.earlier.map((e) => `- ${clean(e.title)}: ${clean(e.idea)}`).join("\n")}\n\n` : ""}Choose the ${IDEAS_PER_RUN} video ads that fit us best, and put the best fit first. An idea fits when competitors' signals speak for it, our product really does what it promises, and we can say it in our own way. One or two may fill a gap instead. Each one takes a different moment, problem or way of telling it. At least ${PER_KIND} of each kind.

${HOW}`;

export const variationsRequest = (o: IdeasInput & { like: AdIdea }) => `${material(o)}

We like this ad:
<our_ad>
${clean(o.like.title)}: ${clean(o.like.idea)}
${o.like.scenes.map((s) => `${s.from}-${s.to} s: ${clean(s.visual)} | ${clean(s.voiceover) || "(silent)"} | ${clean(s.on_screen)}`).join("\n")}
</our_ad>

${o.earlier.length ? `These exist already:\n${o.earlier.map((e) => `- ${clean(e.title)}: ${clean(e.idea)}`).join("\n")}\n\n` : ""}Write ${VARIATIONS} variations of it, all of the kind "${o.like.kind}", the best first. Keep the idea that makes it good and change the rest: another opening, another moment of the day, or another way to tell it. Someone who saw all of them should not feel they saw the same video twice.

${HOW}`;

/** The list builds on one ad of somebody else, the only message in the analysis. */
export const versionsRequest = (o: IdeasInput & { top: Pick<TopAdRef, "kind" | "seen"> }) => `${material(o)}

Message 1 is the ad of another company that we want to learn from. ${o.top.seen ? `This is what happens in the video, in the words of somebody who saw it or saw pictures of it:
<video>
${clean(o.top.seen)}
</video>` : "Nobody has described the video, so go by its text and don't guess what the pictures show."}

Write ${VARIATIONS} ads of our own on the same idea, the closest first. Take over what makes it work: the kind of situation it opens with, the order it tells things in, how it speaks to people, its pace and its length if that fits. Everything else is ours: every sentence, the pictures, the people, the setting and the offer, and only what our product really does. Somebody who knows their ad should not take ours for a copy of it.
The first keeps their build-up step by step. The second opens differently. The third puts the idea into another moment of the day or another setting.
${o.top.kind === "ai" ? 'All of them are of the kind "ai", because the other ad is made with AI too.' : "At least one of each kind; choose for the first the kind that suits the idea better."}
Basis is "same" or "close" for all of them, with message 1 behind it.

${HOW}`;

export const AdIdeasSchema = z.object({
  summary: z.string().describe("For a busy founder, 2 to 4 short sentences: what competitors' ads suggest, and why these ads follow from it"),
  ads: z.array(
    z.object({
      kind: z.enum(["ai", "ugc"]),
      title: z.string().describe("At most 6 words"),
      idea: z.string().describe("The idea in one sentence"),
      why_us: z.string().describe("Why it suits our product and audience, at most 35 words"),
      basis: z.enum(["same", "close", "gap"]).describe("same: competitors' ads use this very idea. close: they use a similar moment or problem. gap: none of the ads we read does"),
      evidence: z.string().describe("What competitors' ads suggest about this idea, at most 35 words. For a gap, what they say instead. No spend, clicks or costs"),
      messages: numbers(`Numbers of the messages that carry this idea or the similar one, at most ${MAX_MESSAGES}, the strongest first. Not other ads of the same company. For a gap, empty`),
      seconds: z.number().int().describe(`Length, ${MIN_SECONDS} to ${MAX_SECONDS}`),
      scenes: z.array(SceneSchema).describe(`3 to 6 scenes without gaps, the first from 0 to ${HOOK_SECONDS}`),
      brief: BriefSchema.nullable().describe("Only for ugc; otherwise null"),
      prompts: z.array(z.object({
        shot: z.string().describe("Which part of the video, e.g. 0-3 s"),
        prompt: z.string().describe("Complete prompt in English for a text-to-video tool: subject, action, place, camera, light, style, length, vertical 9:16. 40 to 80 words"),
      })).describe("Only for ai; otherwise empty"),
      copy: CopySchema,
    }),
  ).describe("The best fit first"),
});
export type AdIdeasAnswer = z.infer<typeof AdIdeasSchema>;
type Answered = AdIdeasAnswer["ads"][number];

export interface IdeasContext {
  brand: PlanBrand;
  analysis: Pick<PlanAnalysis, "messages">;
  /** Everything competitors say, to find copied words. */
  ads: string[];
  /** The idea to vary; null for a fresh list. */
  like: AdIdea | null;
  /** The list makes versions of an ad of somebody else. */
  top?: Pick<TopAdRef, "kind"> | null;
}

/** What is wrong with one ad, in words Claude can act on and a person understands. */
function issuesOf(x: Answered, c: IdeasContext): string[] {
  const issues = sceneIssues(x.scenes, 0, x.seconds);
  const opening = x.scenes[0];
  if (opening && opening.to > HOOK_SECONDS + 1) issues.push(`the opening takes ${opening.to} seconds; people decide in the first ${HOOK_SECONDS}.`);
  for (const s of x.scenes) issues.push(...partIssues(`${s.from}-${s.to} s`, s, s.to - s.from));
  if (x.kind === "ugc" && !x.brief) issues.push("the filming brief is missing.");
  if (x.kind === "ai" && x.prompts.length === 0) issues.push("the prompts are missing.");
  issues.push(...copyIssues(x.copy));
  issues.push(...wordIssues([
    ...x.scenes.flatMap((s) => [s.voiceover, s.on_screen].map((text) => ({ where: `${s.from}-${s.to} s`, text }))),
    ...[x.copy.primary_text, x.copy.headline, x.copy.description].map((text) => ({ where: "Text next to the ad", text })),
  ], c));
  return [...new Set(issues)];
}

const wanted = (c: Pick<IdeasContext, "like" | "top">) => (c.like || c.top ? VARIATIONS : IDEAS_PER_RUN);
/** How many of each kind there have to be at least. */
const perKind = (c: Pick<IdeasContext, "top">, kind: IdeaKind) => (!c.top ? PER_KIND : c.top.kind === "any" ? 1 : kind === "ai" ? VARIATIONS : 0);

export function ideasIssues(a: AdIdeasAnswer, c: IdeasContext): string[] {
  const issues: string[] = [];
  const count = wanted(c);
  if (a.ads.length !== count) issues.push(`Send exactly ${count} ads, not ${a.ads.length}.`);
  if (c.like && a.ads.some((x) => x.kind !== c.like!.kind)) issues.push(`All of them should be of the kind "${c.like.kind}".`);
  if (!c.like) for (const kind of KIND_WORDS) if (a.ads.filter((x) => x.kind === kind).length < perKind(c, kind)) issues.push(`At least ${perKind(c, kind)} ${perKind(c, kind) === 1 ? "ad" : "ads"} should be of the kind "${kind}".`);
  a.ads.forEach((x, i) => {
    const name = `Ad ${i + 1} (${x.title})`;
    if (x.basis !== "gap" && real(x.messages, c.analysis.messages).length === 0) issues.push(`${name}: names no competitor message behind it, so it's a gap.`);
    issues.push(...issuesOf(x, c).map((t) => `${name}, ${t}`), ...[...secretsIn([x.evidence, x.why_us]), ...provenIn([x.evidence, x.why_us])].map((t) => `${name}: ${t}`));
  });
  return [...issues, ...secretsIn([a.summary]), ...provenIn([a.summary])];
}

/** The ads as they are saved, numbered after those that exist. */
export function checkedIdeas(answer: AdIdeasAnswer, c: IdeasContext, existing: AdIdea[]): { summary: string; ideas: AdIdea[] } {
  const a = withoutTags(answer);
  const last = Math.max(0, ...existing.map((i) => i.n));
  return {
    summary: allowed(a.summary) ? a.summary.trim() : "",
    ideas: a.ads.slice(0, Math.min(wanted(c), MAX_IDEAS - existing.length)).map((x, i) => {
      const messages = x.basis === "gap" ? [] : real(x.messages, c.analysis.messages).slice(0, MAX_MESSAGES);
      const basis: IdeaBasis = messages.length ? x.basis : "gap";
      return {
        n: last + i + 1,
        kind: x.kind,
        title: x.title,
        idea: x.idea,
        why_us: allowed(x.why_us) ? x.why_us : "",
        evidence: allowed(x.evidence) ? x.evidence : "",
        basis,
        signal: lower(BASIS_CAP[basis], confidenceCap(messages.map((n) => c.analysis.messages[n - 1]!))),
        messages,
        seconds: x.seconds,
        scenes: x.scenes,
        brief: x.kind === "ugc" ? x.brief : null,
        prompts: x.kind === "ai" ? x.prompts : [],
        copy: { primary_text: x.copy.primary_text.trim(), headline: x.copy.headline.trim(), description: x.copy.description.trim() },
        // What needs a label isn't Claude's call: everything made with AI does.
        ai_disclosure: x.kind === "ai",
        like: c.like?.n ?? null,
        issues: issuesOf(x, c),
      };
    }),
  };
}

export const pickedIdeas = (plan: { ideas: AdIdea[] | null; picked: number[] | null }): AdIdea[] =>
  (plan.picked ?? []).flatMap((n) => plan.ideas?.find((i) => i.n === n) ?? []);
