import { z } from "zod";
import { isSharedHost, websiteHost } from "../ads/input";
import type { FoundAd } from "../ads/providers";
import { cut } from "../cut";
import { messageGroups, type PlanAd } from "./messages";
import { clean, DATA_ONLY, type PlanBrand, productPart, withoutTags } from "./shared";
import { atMost, audiencePart, type For, inAges, isForThem, numbered, pooled, type TopCandidate, type TopPool } from "./top-ads";
import type { AudienceIdea, TopAds, VideoLook } from "./types";

/**
 * "Find top rated AI ad": the ads made with AI that reached the most people of an audience, out of rivals' ads.
 *
 * Meta's library doesn't say how an ad was made, and rivals don't write it into their ads. So the order is:
 * who are the rivals (Claude), which of their video ads reached the most of these people (code), what do those
 * videos look like (Claude, from a few pictures), and which of the AI ones fit us (Claude, see top-ads.ts).
 */

type Ages = Pick<AudienceIdea, "age_min" | "age_max">;

// ---------------------------------------------------------------------------------------------
// Who the rivals are
// ---------------------------------------------------------------------------------------------

const ADVERTISERS = 150;
/** Each costs up to four calls to Meta. */
const RIVALS = 30;

export interface Advertiser {
  page: string;
  name: string;
  site: string;
  reach: number;
  text: string;
}

const reachOf = (a: Pick<PlanAd, "reach_eu" | "reach_uk" | "reach_br">) => (a.reach_eu ?? 0) + (a.reach_uk ?? 0) + (a.reach_br ?? 0);

/** Everybody the search found, the largest first, without our competitors: those are rivals anyway. */
export function advertisersOf(found: FoundAd[], known: Set<string>): Advertiser[] {
  const pages = new Map<string, Advertiser & { best: number }>();
  for (const { ad } of found) {
    if (!ad.page_id || known.has(ad.page_id)) continue;
    const reach = reachOf(ad);
    const p = pages.get(ad.page_id) ?? { page: ad.page_id, name: ad.page_name, site: "", reach: 0, text: "", best: -1 };
    p.reach += reach;
    p.site ||= ad.link_captions.map((c) => websiteHost(c)).find((h) => h && !isSharedHost(h)) ?? "";
    if (reach > p.best && ad.bodies[0]) Object.assign(p, { text: ad.bodies[0], best: reach });
    pages.set(ad.page_id, p);
  }
  return [...pages.values()].sort((a, b) => b.reach - a.reach || a.page.localeCompare(b.page)).slice(0, ADVERTISERS).map(({ best: _, ...p }) => p);
}

export const RivalsSchema = z.object({ rivals: z.array(z.number().int()).describe("Their numbers") });

export const rivalsSystem = `You know the market of apps and digital products. ${DATA_ONLY}`;
export const rivalsRequest = (b: PlanBrand, a: For, list: Advertiser[]) => `${productPart(b)}

${audiencePart(a)}

Advertisers whose video ads contain words our kind of product uses:
${list.map((x, i) => `<advertiser number="${i + 1}" name="${clean(x.name).replace(/"/g, "")}"${x.site ? ` website="${clean(x.site)}"` : ""}>${cut(clean(x.text), 200)}</advertiser>`).join("\n")}

Which of them are our rivals for these people? A rival offers an app, or something else people use on their own, that they could choose in place of ours: it does the same job, or it serves the same wish in another way. Somebody from this audience would understand at once why both are on one list.
Leave out everything that only shares a word with us: shops, toys, games, events, schools, agencies, coaches, banks, news, tools for companies, and apps for another wish. When in doubt, leave it out.`;

export const rivalPages = (answer: z.infer<typeof RivalsSchema>, list: Advertiser[]) =>
  [...new Set(answer.rivals)].flatMap((n) => list[n - 1] ?? []).sort((a, b) => b.reach - a.reach).slice(0, RIVALS).map((x) => x.page);

// ---------------------------------------------------------------------------------------------
// Which videos to look at
// ---------------------------------------------------------------------------------------------

/** New videos per search, in several rounds. Every look is kept, so the next search goes on with the ones after them. */
export const LOOKS = 80;
const EACH = 12;
/** An ad hardly anybody of these ages saw is no model, however it was made. */
const LEAST_PEOPLE = 3000;

/**
 * Video ads in the order worth looking at: the largest of every rival, then everybody's second, and so on.
 * Of one rival, different texts come first, because the same text often means the same video.
 */
export function videosToLook(o: TopPool & { audience: Ages }): PlanAd[] {
  const people = (a: PlanAd) => inAges(a.reach_by_age, o.audience);
  const rivals = new Map<string, PlanAd[]>();
  for (const a of pooled(o).all) {
    if (!a.external_id || people(a) < LEAST_PEOPLE || !isForThem(a.reach_by_age, people(a))) continue;
    rivals.set(a.competitor_id, [...(rivals.get(a.competitor_id) ?? []), a]);
  }
  const turns = [...rivals.values()].flatMap((ads) => {
    const seen = new Map<string, number>();
    return ads
      .sort((a, b) => people(b) - people(a) || a.id.localeCompare(b.id))
      .map((ad) => {
        const text = clean(ad.bodies[0] ?? "").slice(0, 80);
        const copy = seen.get(text) ?? 0;
        seen.set(text, copy + 1);
        return { ad, copy };
      })
      .sort((a, b) => a.copy - b.copy)
      .slice(0, EACH)
      .map(({ ad }, turn) => ({ ad, turn }));
  });
  return turns.sort((a, b) => a.turn - b.turn || people(b.ad) - people(a.ad)).map((t) => t.ad);
}

// ---------------------------------------------------------------------------------------------
// What the videos look like
// ---------------------------------------------------------------------------------------------

export const LooksSchema = z.object({
  ads: z.array(z.object({
    ad: z.number().int().describe("Its number"),
    video: z.string().describe("What happens from the first picture to the last, with the words on screen in English. At most 45 words"),
    signs: z.string().describe("What in the pictures shows how it was made, at most 20 words"),
    made: z.enum(["ai", "partly", "no", "unclear"]),
    style: z.string().describe("What kind of video it is, at most 6 words"),
  })),
});
export type LooksAnswer = z.infer<typeof LooksSchema>;

export const looksSystem = `You know how video ads are made, and you recognise pictures that came out of an AI generator. ${DATA_ONLY}`;
/** Stands in front of the pictures of one ad. */
export const lookHeading = (n: number, a: { name: string; seconds: number; pictures: number }) => `Ad ${n}, by ${clean(a.name)}, ${Math.round(a.seconds)} seconds long. ${a.pictures} pictures from its start to its end:`;
export const looksRequest = `Say for each ad what happens in the video and how its pictures were made.
- made "ai": the pictures that carry the ad came out of an AI generator: its people, its places or its cartoon characters. Recordings of an app, captions and logos next to them change nothing.
- made "partly": at least one whole scene was clearly generated, others were filmed. A scene that only might be generated makes it "unclear".
- made "no": filmed people and places, stock footage, drawings by hand, screen recordings, plain graphics or text.
- made "unclear": the pictures don't show it.

Most ads are filmed, many by their founders or by creators. Call one "ai" or "partly" only if you can point at what shows it: the smooth, glossy 3D look of generated cartoons; faces, skin or light that are too even; hands, writing or objects that melt or make no sense; a person, room or object that changes between two pictures of one scene; a scene nobody could have filmed for such an ad; a note in the picture that says so, in any language (AI, KI, IA, ΤΝ). A handsome picture, a filter, a blurred background or poor quality shows nothing. Neither does a dark, dreamlike or cinematic shot, a close-up, or a full lecture hall, street or office: those are often stock footage.`;

/** Claude's answer by the id of the ad. Numbers that weren't asked for are dropped. */
export function looksOf(answer: LooksAnswer, asked: { id: string; seconds: number }[]): Map<string, VideoLook> {
  const looks = new Map<string, VideoLook>();
  for (const { ad, ...x } of withoutTags(answer).ads) {
    const of = asked[ad - 1];
    if (!of || looks.has(of.id)) continue;
    looks.set(of.id, { made: x.made, style: cut(x.style.trim(), 80), signs: cut(x.signs.trim(), 300), video: cut(x.video.trim(), 600), seconds: of.seconds });
  }
  return looks;
}

/** The ads made with AI, those that reached the most people of these ages first. Ads with filmed scenes come after them. */
export function aiCandidates(o: TopPool & { audience: Ages; looks: Map<string, VideoLook> }): { candidates: TopCandidate[]; looked: TopAds["looked"]; pages: string[] } {
  const pool = pooled(o);
  const ads = videosToLook(o).flatMap((ad) => {
    const look = o.looks.get(ad.external_id!);
    return look && (look.made === "ai" || look.made === "partly") ? [{ ad, look, people: inAges(ad.reach_by_age, o.audience) }] : [];
  });
  const seen = new Set<string>();
  const candidates = numbered(ads.sort((a, b) => Number(b.look.made === "ai") - Number(a.look.made === "ai") || b.people - a.people || a.ad.id.localeCompare(b.ad.id)).flatMap(({ ad, look, people }): TopCandidate[] => {
    // The same video under another number: for another country, or started again.
    const video = `${ad.competitor_id} ${Math.round(look.seconds)}`;
    if (seen.has(video)) return [];
    // The numbers are those of this video alone: others with the same text may be filmed. Without a text, what happens stands in for it.
    const message = messageGroups([ad.bodies.some((b) => b.trim()) ? ad : { ...ad, hook: look.video }], pool.names).groups[0]?.message;
    const watch = message?.examples[0]?.url;
    if (!message || !watch) return [];
    seen.add(video);
    return [{ message, site: pool.siteOf([ad]), watch, in_ages: atMost(people, message), look }];
  }));
  return { candidates, looked: pool.looked, pages: pool.pagesOf(candidates) };
}
