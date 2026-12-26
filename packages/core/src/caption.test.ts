import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CaptionOutputSchema,
  composeCaption,
  glossaryForLocale,
  IG_LIMITS,
  normalizeHashtags,
  parseCaptionOutput,
  screenshotLink,
  validateCaption,
} from "./caption";

const rules = { bannedClaims: ["guaranteed", "cure"], glossary: [] };

describe("CaptionOutputSchema", () => {
  it("accepts a well-formed output", () => {
    const v = parseCaptionOutput({ caption: "Hi", hashtags: ["a"], notes: "ok" });
    expect(v.caption).toBe("Hi");
  });
  it("rejects missing fields and wrong types", () => {
    expect(() => parseCaptionOutput({ caption: "Hi" })).toThrow(z.ZodError);
    expect(() => parseCaptionOutput({ caption: 1, hashtags: [], notes: "" })).toThrow(z.ZodError);
    expect(CaptionOutputSchema.safeParse({ caption: "x", hashtags: "a,b", notes: "" }).success).toBe(false);
  });
  it("produces a JSON schema usable for structured outputs", () => {
    const js = z.toJSONSchema(CaptionOutputSchema) as { required: string[] };
    expect(js.required.sort()).toEqual(["caption", "hashtags", "notes"]);
  });
});

describe("hashtags", () => {
  it("normalizes leading # and whitespace", () => {
    expect(normalizeHashtags(["#study", " ##Focus ", "", "#"])).toEqual(["study", "Focus"]);
  });
  it("composes caption + hashtag block", () => {
    expect(composeCaption(" Learn faster. ", ["#a", "b"])).toBe("Learn faster.\n\n#a #b");
    expect(composeCaption("Only body", [])).toBe("Only body");
  });
});

describe("validateCaption", () => {
  it("passes a clean caption", () => {
    expect(validateCaption({ caption: "Study smarter with Flashblock.", hashtags: ["study"] }, rules)).toEqual([]);
  });
  it("flags empty caption", () => {
    expect(validateCaption({ caption: "  ", hashtags: [] }, rules).map((i) => i.code)).toContain("empty_caption");
  });
  it("enforces the 2,200 character limit including hashtags", () => {
    const caption = "x".repeat(IG_LIMITS.captionMaxChars - 5);
    const codes = validateCaption({ caption, hashtags: ["abcdef"] }, rules).map((i) => i.code);
    expect(codes).toContain("caption_too_long");
    expect(validateCaption({ caption: "x".repeat(IG_LIMITS.captionMaxChars), hashtags: [] }, rules)).toEqual([]);
  });
  it("counts characters as code points (emoji = 1)", () => {
    const caption = "🔥".repeat(IG_LIMITS.captionMaxChars);
    expect(validateCaption({ caption, hashtags: [] }, rules)).toEqual([]);
  });
  it("enforces max 30 hashtags, including inline ones", () => {
    const tags = Array.from({ length: 31 }, (_, i) => `t${i}`);
    expect(validateCaption({ caption: "x", hashtags: tags }, rules).map((i) => i.code)).toContain("too_many_hashtags");
    const tags29 = Array.from({ length: 29 }, (_, i) => `t${i}`);
    expect(validateCaption({ caption: "x #one #two", hashtags: tags29 }, rules).map((i) => i.code)).toContain(
      "too_many_hashtags",
    );
    expect(validateCaption({ caption: "x", hashtags: tags.slice(0, 30) }, rules)).toEqual([]);
  });
  it("rejects invalid and duplicate hashtags", () => {
    const codes = validateCaption({ caption: "x", hashtags: ["ok_1", "no-dash", "Study", "study", "ñandú"] }, rules).map(
      (i) => i.code,
    );
    expect(codes.filter((c) => c === "invalid_hashtag")).toHaveLength(1);
    expect(codes).toContain("duplicate_hashtag");
  });
  it("flags banned claims case-insensitively on word boundaries", () => {
    expect(validateCaption({ caption: "GUARANTEED results", hashtags: [] }, rules).map((i) => i.code)).toEqual([
      "banned_claim",
    ]);
    expect(validateCaption({ caption: "No secure claims here", hashtags: ["cure"] }, rules).map((i) => i.code)).toEqual([
      "banned_claim",
    ]);
    // "secure" contains "cure" but is not the word "cure"
    expect(validateCaption({ caption: "Stay secure", hashtags: [] }, rules)).toEqual([]);
  });
  it("requires do-not-translate glossary terms verbatim when they appear in the source", () => {
    const r = { bannedClaims: [], glossary: [{ term: "Flashblock" }], sourceText: "Try Flashblock today" };
    expect(validateCaption({ caption: "Prueba Flashblock hoy", hashtags: [] }, r)).toEqual([]);
    expect(validateCaption({ caption: "Prueba FLASHBLOCK hoy", hashtags: [] }, r).map((i) => i.code)).toEqual([
      "glossary_translated",
    ]);
    expect(validateCaption({ caption: "Prueba la app hoy", hashtags: [] }, r).map((i) => i.code)).toEqual([
      "glossary_missing",
    ]);
    // Not in source → not required
    expect(validateCaption({ caption: "Hola", hashtags: [] }, { ...r, sourceText: "Hello" })).toEqual([]);
  });
  it("requires fixed translations", () => {
    const r = {
      bannedClaims: [],
      glossary: [{ term: "Screen Time", translation: "Tiempo de uso", locale: "es" }],
      sourceText: "Works with Screen Time",
    };
    expect(validateCaption({ caption: "Funciona con Tiempo de uso", hashtags: [] }, r)).toEqual([]);
    expect(validateCaption({ caption: "Funciona con tiempo en pantalla", hashtags: [] }, r).map((i) => i.code)).toEqual([
      "glossary_missing",
    ]);
  });
});

describe("glossaryForLocale", () => {
  const terms = [
    { term: "Flashblock", translation: null, locale: null },
    { term: "Screen Time", translation: "Tiempo de uso", locale: "es" },
    { term: "Screen Time", translation: "Tiempo en pantalla", locale: "es-MX" },
    { term: "Screen Time", translation: "Temps d'écran", locale: "fr" },
  ];
  it("picks the most specific entry per term", () => {
    expect(glossaryForLocale(terms, "es-MX").map((t) => t.translation)).toEqual([null, "Tiempo en pantalla"]);
    expect(glossaryForLocale(terms, "es-ES").map((t) => t.translation)).toEqual([null, "Tiempo de uso"]);
    expect(glossaryForLocale(terms, "de-DE").map((t) => t.term)).toEqual(["Flashblock"]);
  });
});

describe("the store link in TikTok captions", () => {
  const link = screenshotLink("https://apps.apple.com/app/id6819303241?mt=8")!;
  const codes = (caption: string) =>
    validateCaption({ caption, hashtags: [] }, { platform: "tiktok", bannedClaims: [], glossary: [], linkLine: link }).map((i) => i.code);
  it("drops what would make the link wrap", () => {
    expect(link).toBe("apps.apple.com/app/id6819303241");
    expect(screenshotLink("https://flashblock.app/")).toBe("flashblock.app");
    expect(screenshotLink(null)).toBeNull();
  });
  it("must be exact and alone on a line below the hook", () => {
    expect(codes(`Hook\nScreenshot this, tap the link:\n${link}\nMore`)).toEqual([]);
    expect(codes(`Hook\nGet it: ${link}`)).toEqual(["link_line"]);
    expect(codes(`Hook\nhttps://${link}`)).toEqual(["link_line"]);
    expect(codes(`${link}\nHook`)).toEqual(["link_line"]);
    expect(codes("Hook\napps.apple.com/app/id681930324")).toEqual(["link_line"]);
  });
});
