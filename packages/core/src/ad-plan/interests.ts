import { z } from "zod";
import { clean, DATA_ONLY, numbers } from "./shared";
import type { AudienceIdea, Interest } from "./types";
import { isPrivate } from "./users";

/**
 * Interests for our own ads, out of Meta's list. Claude proposes words, code looks them up, and Claude picks
 * from what Meta really offers: the search is loose ("Anki" finds the New York Yankees).
 */

export const MAX_INTERESTS = 6;
const MAX_TERMS = 32;
const TERM_CHARS = 60;
/** Any one of the chosen interests is enough for Meta, so a huge one makes all the others pointless. */
const MAX_PEOPLE = 200_000_000;

export type AudienceTerms = Pick<AudienceIdea, "n" | "name" | "who"> & { terms: string[] };

/** What to look up, each once. */
export function interestTerms(audiences: AudienceTerms[]): string[] {
  const terms = new Map<string, string>();
  // One from each in turn, so that a cut hits all audiences alike.
  for (let i = 0; i < Math.max(0, ...audiences.map((a) => a.terms.length)); i++) {
    for (const a of audiences) {
      const t = clean(a.terms[i] ?? "").slice(0, TERM_CHARS);
      if (t.length >= 2 && !isPrivate(t) && !terms.has(t.toLowerCase())) terms.set(t.toLowerCase(), t);
    }
  }
  return [...terms.values()].slice(0, MAX_TERMS);
}

/** Without those that fit almost everybody. */
export const narrowEnough = (list: Interest[]) => list.filter((i) => (i.high ?? 0) <= MAX_PEOPLE);

const round = (n: number) => Number(n.toPrecision(2));
/** Meta's own guess, worldwide: "30 to 36 million people". */
export function sizeWords(i: Pick<Interest, "low" | "high">): string {
  if (!i.low || !i.high) return "size unknown";
  const [low, high] = [round(i.low), round(i.high)];
  const [unit, word] = high >= 1e9 ? [1e9, " billion"] : high >= 1e6 ? [1e6, " million"] : [1, ""];
  const say = (n: number) => (n / unit).toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${low === high ? "" : `${say(low)} to `}${say(high)}${word} people`;
}

export const interestsSystem = `You choose interests in Meta Ads Manager for audiences that are already decided. You see what Meta's search returned. It is loose: many results only share a word or nothing at all with what was looked up.

- Choose an interest only if people who have it are likely to be the people described.
- Leave out near misses, places and organisations that only share a word, and interests so wide that they fit almost everybody.
- Leave out anything about health, illness, religion, origin, politics, sexuality or money troubles.
- At most ${MAX_INTERESTS} for an audience, the best fit first. Fewer is fine, and none if nothing fits.

${DATA_ONLY}`;

export const interestsRequest = (audiences: AudienceTerms[], found: Interest[]) => `<audiences>
${audiences.map((a) => `${a.n}. ${clean(a.name)}: ${clean(a.who)}`).join("\n")}
</audiences>

<interests>
${found.map((i, k) => `${k + 1}. ${clean(i.name)} (${sizeWords(i)})`).join("\n")}
</interests>

Which of these interests fit which audience?`;

export const InterestsSchema = z.object({
  audiences: z.array(z.object({ audience: z.number().int().describe("Number of the audience"), interests: numbers("Numbers of the interests that fit, the best first; empty if none does") })),
});
export type InterestsAnswer = z.infer<typeof InterestsSchema>;

export const checkedInterests = (answer: InterestsAnswer, n: number, found: Interest[]): Interest[] =>
  [...new Set(answer.audiences.filter((a) => a.audience === n).flatMap((a) => a.interests))].map((k) => found[k - 1]).filter((i): i is Interest => !!i && !isPrivate(i.name)).slice(0, MAX_INTERESTS);

/** Those a person left ticked. */
export const usedInterests = (list: Interest[] | null | undefined) => (list ?? []).filter((i) => !i.off);
