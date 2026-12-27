/** Reads the list of competitors a person pastes: names, websites, Page and Ad Library links. */

export const MAX_COMPETITORS_AT_ONCE = 30;

export interface CompetitorInput {
  /** As pasted. */
  input: string;
  /** What to call it until the lookup finds the real name. */
  name: string;
  website: string | null;
  facebookPageId: string | null;
  tiktokName: string | null;
}

/** "https://www.Example.com/path" → "example.com"; null if it isn't a web address. */
export function websiteHost(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]$/.test(host) ? host : null;
}

/** Sites that host other companies' pages, so their domain isn't the competitor's website. */
const SHARED_HOSTS = ["facebook.com", "fb.com", "fb.me", "instagram.com", "tiktok.com", "apps.apple.com", "itunes.apple.com", "play.google.com", "youtube.com", "linkedin.com", "x.com", "twitter.com", "linktr.ee", "onelink.me", "app.link", "bit.ly"];
export const isSharedHost = (host: string) => SHARED_HOSTS.some((s) => host === s || host.endsWith(`.${s}`));

/** The Page ID in a Page or Ad Library link, or a bare ID. */
export function facebookPageId(text: string): string | null {
  const t = text.trim();
  if (/^\d{5,25}$/.test(t)) return t;
  const host = websiteHost(t);
  if (!host || !(host === "facebook.com" || host.endsWith(".facebook.com"))) return null;
  const url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  const id = url.searchParams.get("view_all_page_id") ?? (url.pathname.startsWith("/profile.php") ? url.searchParams.get("id") : null) ?? /^\/(?:p|pages)\/(?:[^/]*[-/])?(\d{5,25})\/?$/.exec(url.pathname)?.[1];
  return id && /^\d{5,25}$/.test(id) ? id : null;
}

const titleCase = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
const nameFromPath = (part: string) => titleCase(part.replace(/[-_.]+/g, " ").trim());
/** A broken escape in a pasted link stays as it is. */
const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

function readOne(raw: string): CompetitorInput | null {
  // List markers and quotes people paste along.
  const input = raw.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "").replace(/^["'“”]+|["'“”]+$/g, "").trim().slice(0, 500);
  if (!input) return null;
  const base: CompetitorInput = { input, name: input.slice(0, 200), website: null, facebookPageId: null, tiktokName: null };
  const pageId = facebookPageId(input);
  const host = websiteHost(input);
  if (!host) return pageId ? { ...base, name: `Facebook Page ${pageId}`, facebookPageId: pageId } : base;

  const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  const parts = url.pathname.split("/").filter(Boolean).map(decode);
  const first = parts[0] ?? "";
  if (host === "facebook.com" || host.endsWith(".facebook.com")) {
    if (pageId) return { ...base, name: `Facebook Page ${pageId}`, facebookPageId: pageId };
    return first && first !== "ads" ? { ...base, name: nameFromPath(first).slice(0, 200) } : base;
  }
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
    const handle = first.startsWith("@") ? first.slice(1) : (url.searchParams.get("adv_name") ?? "");
    return handle ? { ...base, name: nameFromPath(handle).slice(0, 200), tiktokName: handle } : base;
  }
  if (host === "apps.apple.com") {
    const slug = parts[parts.indexOf("app") + 1];
    return slug && !/^id\d+$/.test(slug) ? { ...base, name: nameFromPath(slug).slice(0, 200) } : base;
  }
  if (isSharedHost(host)) return first ? { ...base, name: nameFromPath(first.replace(/^@/, "")).slice(0, 200) } : base;
  return { ...base, name: titleCase(host.split(".").at(-2) ?? host), website: host };
}

/** One competitor per line, or separated by commas. "Acme, Inc." stays one name. */
export function parseCompetitorList(text: string): CompetitorInput[] {
  const seen = new Set<string>();
  const out: CompetitorInput[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const piece of line.replace(/,\s*(inc|llc|ltd|gmbh|corp|co)\b\.?/gi, " $1").split(/[,;\t]/)) {
      const c = readOne(piece);
      if (!c) continue;
      const key = c.website ?? c.facebookPageId ?? c.name.toLowerCase();
      if (seen.has(key) || seen.has(c.name.toLowerCase())) continue;
      seen.add(key);
      seen.add(c.name.toLowerCase());
      out.push(c);
    }
  }
  return out;
}
