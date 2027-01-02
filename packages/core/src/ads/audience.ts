import { shortName } from "./match";
import { AGE_GROUPS, type AdTargeting, type AgeGroup, type AgeReach, type CompetitorReachRow, type CompetitorTargetingRow, type ReachByAge } from "./types";

/**
 * Who competitors' ads are for. Two different things: what they chose (ages, gender, countries), which is
 * mostly "everyone", and who the ads reached, which Meta's system decides. Interests, lookalikes and
 * customer lists are not public.
 */

/** Below this many people the shares are noise. */
export const MIN_PEOPLE = 500;
/** The ages that together make up this much of the reach count as the people an ad mostly reached. */
const MOST = 0.7;

export interface ReachedPeople {
  total: number;
  /** Every age group, in order; the shares add up to 1. */
  ages: { age: AgeGroup; share: number }[];
  /** Women among those whose gender Meta gave; null if it gave none. */
  women: number | null;
  /** The shortest run of neighbouring age groups with at least 70% of the people. */
  mostly: { from: AgeGroup; to: AgeGroup; share: number };
}

const sum = (r: AgeReach | undefined) => (r ? r.men + r.women + r.unknown : 0);

export function addReach(a: ReachByAge, b: ReachByAge): ReachByAge {
  const out: ReachByAge = {};
  for (const age of AGE_GROUPS) {
    const x = a[age];
    const y = b[age];
    if (x || y) out[age] = { men: (x?.men ?? 0) + (y?.men ?? 0), women: (x?.women ?? 0) + (y?.women ?? 0), unknown: (x?.unknown ?? 0) + (y?.unknown ?? 0) };
  }
  return out;
}

/** null if too few people were reached to say anything about them. */
export function reachedPeople(reach: ReachByAge): ReachedPeople | null {
  const counts = AGE_GROUPS.map((age) => sum(reach[age]));
  const total = counts.reduce((x, y) => x + y, 0);
  if (total < MIN_PEOPLE) return null;
  const men = AGE_GROUPS.reduce((n, age) => n + (reach[age]?.men ?? 0), 0);
  const women = AGE_GROUPS.reduce((n, age) => n + (reach[age]?.women ?? 0), 0);
  let best = { from: 0, to: counts.length - 1, n: total };
  for (let from = 0; from < counts.length; from++) {
    let n = 0;
    for (let to = from; to < counts.length; to++) {
      n += counts[to]!;
      if (n < total * MOST) continue;
      const shorter = to - from - (best.to - best.from);
      if (shorter < 0 || (shorter === 0 && n > best.n)) best = { from, to, n };
      break;
    }
  }
  return {
    total,
    ages: AGE_GROUPS.map((age, i) => ({ age, share: counts[i]! / total })),
    women: men + women > 0 ? women / (men + women) : null,
    mostly: { from: AGE_GROUPS[best.from]!, to: AGE_GROUPS[best.to]!, share: best.n / total },
  };
}

const first = (age: AgeGroup) => (age === "65+" ? 65 : Number(age.split("-")[0]));
const last = (age: AgeGroup) => (age === "65+" ? null : Number(age.split("-")[1]));

/** "18 to 34", "25 and older" */
export function agesWords(from: number, to: number | null): string {
  if (to === null || to >= 65) return from <= 13 ? "all ages" : `${from} and older`;
  return from === to ? String(from) : `${from} to ${to}`;
}
export const groupWords = (from: AgeGroup, to: AgeGroup) => agesWords(first(from), last(to));

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Half a line for lists: "83% aged 18 to 34, 67% women" */
export function peopleWords(p: ReachedPeople): string {
  return `${percent(p.mostly.share)} aged ${groupWords(p.mostly.from, p.mostly.to)}${p.women === null ? "" : `, ${percent(p.women)} women`}`;
}

/** How many of the people an ad reached are in these ages. The ages have to be the edges of Meta's groups. */
export const peopleWithin = (reach: ReachByAge, from: number, to: number): number =>
  AGE_GROUPS.filter((age) => first(age) >= from && (last(age) ?? 65) <= to).reduce((n, age) => n + sum(reach[age]), 0);

/** The same as a share. */
export function shareWithin(p: ReachedPeople, from: number, to: number): number {
  return p.ages.filter(({ age }) => first(age) >= from && (last(age) ?? 65) <= to).reduce((n, a) => n + a.share, 0);
}

/** The ages somebody chose for an ad. Meta writes 65 for "65 and older"; null if the library doesn't say. */
export function chosenAges(t: AdTargeting): string | null {
  const [from, to] = t.ages ?? [];
  const low = Number.parseInt(from ?? "", 10);
  const high = Number.parseInt(to ?? "", 10);
  return Number.isFinite(low) && Number.isFinite(high) ? agesWords(low, high) : null;
}

export const chosenGender = (gender: string | undefined): string | null =>
  !gender ? null : /^all$/i.test(gender) ? "everyone" : /^(women|female)$/i.test(gender) ? "women" : /^(men|male)$/i.test(gender) ? "men" : gender.toLowerCase();

/** One competitor: what it chose for its ads, and whom they reached. Built from the two views. */
export interface CompetitorAudience {
  competitor_id: string;
  competitor: string;
  /** The most used first. */
  ages: { ages: string; ads: number }[];
  genders: { gender: string; ads: number }[];
  reached: ReachedPeople | null;
}

const counted = <K extends string>(key: K, rows: { value: string | null; ads: number }[]) => {
  const n = new Map<string, number>();
  for (const r of rows) if (r.value) n.set(r.value, (n.get(r.value) ?? 0) + r.ads);
  return [...n].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([value, ads]) => ({ [key]: value, ads })) as ({ ads: number } & Record<K, string>)[];
};

export function competitorAudiences(competitors: { id: string; name: string }[], targeting: CompetitorTargetingRow[], reach: CompetitorReachRow[]): CompetitorAudience[] {
  return competitors.map((c) => {
    const chosen = targeting.filter((t) => t.competitor_id === c.id);
    const byAge: ReachByAge = {};
    for (const r of reach) if (r.competitor_id === c.id) byAge[r.age] = { men: r.men, women: r.women, unknown: r.unknown };
    return {
      competitor_id: c.id,
      competitor: shortName(c.name),
      ages: counted("ages", chosen.map((t) => ({ value: chosenAges({ ages: t.ages ?? undefined }), ads: t.ads }))),
      genders: counted("gender", chosen.map((t) => ({ value: chosenGender(t.gender ?? undefined), ads: t.ads }))),
      reached: reachedPeople(byAge),
    };
  });
}

/** "18 and older (1,056 ads), 25 and older (22)" */
export function chosenWords(rows: { ads: number; ages?: string; gender?: string }[]): string {
  const [only, ...rest] = rows;
  if (!only) return "";
  const name = (r: (typeof rows)[number]) => r.ages ?? r.gender ?? "";
  return rest.length === 0 ? name(only) : rows.slice(0, 3).map((r, i) => `${name(r)} (${r.ads.toLocaleString("en-US")}${i === 0 ? " ads" : ""})`).join(", ");
}
