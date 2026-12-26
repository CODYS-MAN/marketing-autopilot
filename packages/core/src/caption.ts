import { z } from "zod";

/** Instagram platform limits (Graph API rejects anything above these). */
export const IG_LIMITS = {
  captionMaxChars: 2200,
  hashtagsMax: 30,
  hashtagMaxChars: 100,
} as const;

/** TikTok caption limits (video caption; photo posts also have a 90-character title). */
export const TIKTOK_CAPTION_LIMITS = {
  captionMaxChars: 2200,
  hashtagsMax: 30,
  hashtagMaxChars: 100,
} as const;
const TIKTOK_PHOTO_TITLE_MAX = 90;

/**
 * The store link as TikTok captions show it. Nothing in a caption can be tapped, so viewers
 * screenshot it and open the link from the screenshot. That only works when the whole link fits
 * on one line: with "https://" it wraps, and the phone then finds just the first half.
 */
export function screenshotLink(url: string | null | undefined): string | null {
  return url ? url.trim().replace(/^https?:\/\//i, "").replace(/[?#].*$/, "").replace(/\/+$/, "") || null : null;
}

export function captionLimits(platform: "instagram" | "tiktok" = "instagram") {
  return platform === "tiktok" ? TIKTOK_CAPTION_LIMITS : IG_LIMITS;
}

/**
 * Shape Claude must return (passed to the API as structured-output JSON schema).
 * Keep this free of length/regex constraints — limits are checked in
 * `validateCaption` so we can feed precise errors back on a retry.
 */
export const CaptionOutputSchema = z.object({
  caption: z
    .string()
    .describe("Post caption body WITHOUT hashtags. Line breaks allowed. Include the call to action."),
  hashtags: z
    .array(z.string())
    .describe("Hashtags without the leading '#', most relevant first, tuned for the target locale."),
  notes: z
    .string()
    .describe("One short sentence for the human reviewer: choices made, anything uncertain. Not published."),
});
export type CaptionOutput = z.infer<typeof CaptionOutputSchema>;

export interface GlossaryTerm {
  term: string;
  /** null/undefined = never translate (keep `term` verbatim). */
  translation?: string | null;
  locale?: string | null;
}

export interface CaptionRules {
  /** Which network's limits apply (default Instagram). */
  platform?: "instagram" | "tiktok";
  /** TikTok photo posts: the caption's first line becomes a title of at most 90 characters. */
  tiktokPhoto?: boolean;
  /** A link the caption must show exactly like this, alone on its line (see `screenshotLink`). */
  linkLine?: string | null;
  bannedClaims: string[];
  /** Glossary entries that apply to the target locale (plus locale-agnostic ones). */
  glossary: GlossaryTerm[];
  /** The English master; used to know which glossary terms must survive transcreation. */
  sourceText?: string;
}

export interface CaptionIssue {
  code:
    | "empty_caption"
    | "caption_too_long"
    | "title_too_long"
    | "link_line"
    | "too_many_hashtags"
    | "invalid_hashtag"
    | "duplicate_hashtag"
    | "banned_claim"
    | "glossary_missing"
    | "glossary_translated";
  message: string;
}

const HASHTAG_RE = /^[\p{L}\p{N}_]+$/u;

/** Strip leading '#', trim, drop empties. Preserves original casing. */
export function normalizeHashtags(tags: string[]): string[] {
  return tags.map((t) => t.trim().replace(/^#+/, "").trim()).filter((t) => t.length > 0);
}

/** Caption + hashtag block exactly as it will be sent to Instagram. */
export function composeCaption(caption: string, hashtags: string[]): string {
  const tags = normalizeHashtags(hashtags);
  const body = caption.trim();
  if (tags.length === 0) return body;
  return `${body}\n\n${tags.map((t) => `#${t}`).join(" ")}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive whole-word-ish match (unicode aware). */
export function containsPhrase(haystack: string, phrase: string): boolean {
  const p = phrase.trim();
  if (!p) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(p)}(?=$|[^\\p{L}\\p{N}])`, "iu");
  return re.test(haystack);
}

/**
 * Rule checks beyond the JSON shape: IG limits, banned claims, glossary.
 * Returns an empty array when the caption is publishable.
 */
export function validateCaption(output: Pick<CaptionOutput, "caption" | "hashtags">, rules: CaptionRules): CaptionIssue[] {
  const issues: CaptionIssue[] = [];
  const tags = normalizeHashtags(output.hashtags);
  const full = composeCaption(output.caption, tags);

  const limits = captionLimits(rules.platform);
  const network = rules.platform === "tiktok" ? "TikTok" : "Instagram";
  // TikTok counts UTF-16 code units; Instagram counts characters.
  const length = rules.platform === "tiktok" ? full.length : [...full].length;

  if (!output.caption.trim()) {
    issues.push({ code: "empty_caption", message: "Caption is empty." });
  }
  if (length > limits.captionMaxChars) {
    issues.push({
      code: "caption_too_long",
      message: `Caption plus hashtags is ${length} characters; ${network} allows ${limits.captionMaxChars}.`,
    });
  }
  if (rules.platform === "tiktok" && rules.tiktokPhoto) {
    const first = output.caption.trim().split(/\r?\n/)[0]?.trim() ?? "";
    if (first.length > TIKTOK_PHOTO_TITLE_MAX) {
      issues.push({
        code: "title_too_long",
        message: `The first line is the TikTok photo title and has ${first.length} characters; keep it to ${TIKTOK_PHOTO_TITLE_MAX}.`,
      });
    }
  }
  if (rules.linkLine && !output.caption.split(/\r?\n/).slice(1).some((l) => l.trim() === rules.linkLine)) {
    issues.push({
      code: "link_line",
      message: `The caption needs the link ${rules.linkLine} exactly like that, alone on its own line below the first line.`,
    });
  }
  if (tags.length > limits.hashtagsMax) {
    issues.push({
      code: "too_many_hashtags",
      message: `${tags.length} hashtags; ${network} allows ${limits.hashtagsMax}.`,
    });
  }
  // Hashtags inside the body also count toward the limit.
  const inlineTags = output.caption.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  if (tags.length + inlineTags.length > limits.hashtagsMax && tags.length <= limits.hashtagsMax) {
    issues.push({
      code: "too_many_hashtags",
      message: `${tags.length + inlineTags.length} hashtags including ones in the caption body; ${network} allows ${limits.hashtagsMax}.`,
    });
  }
  const seen = new Set<string>();
  for (const t of tags) {
    if (!HASHTAG_RE.test(t) || [...t].length > limits.hashtagMaxChars) {
      issues.push({ code: "invalid_hashtag", message: `Hashtag "#${t}" may only contain letters, digits and underscores.` });
    }
    const key = t.toLocaleLowerCase();
    if (seen.has(key)) issues.push({ code: "duplicate_hashtag", message: `Hashtag "#${t}" is repeated.` });
    seen.add(key);
  }

  for (const claim of rules.bannedClaims) {
    if (containsPhrase(full, claim)) {
      issues.push({ code: "banned_claim", message: `Contains banned claim "${claim}".` });
    }
  }

  for (const g of rules.glossary) {
    const usedInSource = rules.sourceText ? containsPhrase(rules.sourceText, g.term) : false;
    if (!usedInSource) continue;
    if (g.translation) {
      // Fixed translation: the target term must appear.
      if (!containsPhrase(full, g.translation) && !containsPhrase(full, g.term)) {
        issues.push({
          code: "glossary_missing",
          message: `"${g.term}" must be rendered as "${g.translation}".`,
        });
      }
    } else if (!full.includes(g.term)) {
      issues.push({
        code: containsPhrase(full, g.term) ? "glossary_translated" : "glossary_missing",
        message: `"${g.term}" must appear verbatim (do not translate or change its casing).`,
      });
    }
  }
  return issues;
}

/** Parse untrusted JSON (e.g. a manual edit) into a CaptionOutput or throw a ZodError. */
export function parseCaptionOutput(value: unknown): CaptionOutput {
  return CaptionOutputSchema.parse(value);
}

/**
 * Glossary entries relevant for a locale. For each term the most specific entry
 * wins: exact locale (es-MX) > language (es) > locale-agnostic.
 */
export function glossaryForLocale<T extends GlossaryTerm>(terms: T[], locale: string): T[] {
  const loc = locale.toLowerCase();
  const lang = loc.split("-")[0];
  const rank = (t: T): number => {
    if (!t.locale) return 1;
    const l = t.locale.toLowerCase();
    if (l === loc) return 3;
    if (l === lang) return 2;
    return 0;
  };
  const best = new Map<string, T>();
  for (const t of terms) {
    const r = rank(t);
    if (r === 0) continue;
    const key = t.term.toLowerCase();
    const prev = best.get(key);
    if (!prev || rank(prev) < r) best.set(key, t);
  }
  return [...best.values()];
}
