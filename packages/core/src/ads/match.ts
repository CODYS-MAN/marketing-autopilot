import type { AdvertiserCandidate } from "./providers";
import type { AdsIdentity, IdentityKind } from "./types";

/** "Duolingo, Inc." and "duolingo" are the same name; "Duolingo English Test" is not. */
export const normalName = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+(inc|llc|ltd|limited|gmbh|corp|co|app)$/, "")
    .replace(/\s+/g, "");

/** App Store names carry a tagline: "Opal: Screen Time Control (Opal OS)" is "Opal". */
export const shortName = (s: string) => s.split(/\s*[:(|・]\s*|\s+[-–—]\s+/)[0]!.trim() || s.trim();

const sameSite = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

export type PageMatch =
  | { kind: "match"; page: AdvertiserCandidate; evidence: string }
  | { kind: "choose"; pages: AdvertiserCandidate[] }
  | { kind: "none" };

const MAX_CHOICES = 6;

/**
 * Which Facebook Page belongs to a competitor. A Page is taken without asking only if its name is
 * the same, its ads show the competitor's website, and it's the only such Page: anybody can name a
 * Page after a brand. Everything else is for a person to decide.
 */
export function pickPage(found: AdvertiserCandidate[], who: { name: string; website: string | null }): PageMatch {
  const wanted = [...new Set([normalName(who.name), normalName(shortName(who.name))])].filter(Boolean);
  if (wanted.length === 0) return { kind: "none" };
  const site = who.website;
  const scored = found
    .map((page) => {
      const name = normalName(page.name);
      return { page, same: wanted.includes(name), near: wanted.some((w) => name.includes(w) || (name.length >= 4 && w.includes(name))), site: !!site && page.domains.some((d) => sameSite(d, site)) };
    })
    .filter((s) => s.same || s.near || s.site)
    .sort((a, b) => Number(b.same) + Number(b.site) - Number(a.same) - Number(a.site) || b.page.ads - a.page.ads);
  if (scored.length === 0) return { kind: "none" };
  const sure = scored.filter((s) => s.same && s.site);
  const only = sure[0];
  if (only && sure.length === 1) return { kind: "match", page: only.page, evidence: `Same name, and its ads show ${site}.` };
  return { kind: "choose", pages: scored.slice(0, MAX_CHOICES).map((s) => s.page) };
}

/** One list from several searches. */
export function mergeAdvertisers(lists: AdvertiserCandidate[][]): AdvertiserCandidate[] {
  const byId = new Map<string, AdvertiserCandidate>();
  for (const c of lists.flat()) {
    const old = byId.get(c.id);
    byId.set(c.id, old ? { ...old, ads: Math.max(old.ads, c.ads), domains: [...new Set([...old.domains, ...c.domains])] } : c);
  }
  return [...byId.values()];
}

/** The kinds a person still has to choose for: candidates, and none confirmed. */
export function openChoices(ids: Pick<AdsIdentity, "kind" | "status">[]): IdentityKind[] {
  const confirmed = new Set(ids.filter((i) => i.status === "confirmed").map((i) => i.kind));
  return [...new Set(ids.filter((i) => i.status === "candidate").map((i) => i.kind))].filter((k) => !confirmed.has(k));
}
