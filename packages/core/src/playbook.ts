import { formatInTimeZone } from "date-fns-tz";
import { z } from "zod";
import { containsPhrase, type GlossaryTerm } from "./caption";
import type { ReelMood } from "./music";
import { isValidTimeZone } from "./slotting";

/**
 * Carousel playbooks: a user prompt + reference slides → a slide template (HTML/CSS with
 * {{placeholders}}) that Claude builds once and the user approves → candidate carousels
 * whose slide text fills the template, rendered to 1080×1350 JPEGs per locale.
 */

export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;
export const CAROUSEL_MAX_SLIDES = 10;
/** Values a template may use besides its own fields. */
export const BUILTIN_PLACEHOLDERS = ["slide_number", "slide_count", "handle", "brand"] as const;

/** A problem in a template or in slide content; messages are written to be fed back to Claude. */
export interface SlideIssue {
  code: string;
  message: string;
}

export type TemplateStatus = "none" | "building" | "ready" | "approved" | "failed";
export type LayoutRole = "hook" | "body" | "cta";

// ---------------------------------------------------------------------------
// Schemas (also used as Claude structured-output formats)
// ---------------------------------------------------------------------------

export const TemplateFieldSchema = z.object({
  name: z.string().describe("Placeholder name: lowercase letters, digits and underscores, e.g. headline"),
  description: z.string().describe("What text goes here, e.g. 'the hook: a bold promise or question'"),
  max_chars: z.number().int().describe("Most characters that still fit the box at the designed font size (0 for screenshot fields)"),
  kind: z
    .enum(["text", "screenshot"])
    .optional()
    .describe('"text" (default) for words; "screenshot" for an app screen from the brand kit, used only as <img src="{{field}}">'),
});

export const LayoutSchema = z.object({
  name: z.string().describe("Unique layout name, e.g. hook, tip, list, quote, cta"),
  role: z.enum(["hook", "body", "cta"]).describe("hook = first slide, body = middle slides, cta = last slide"),
  description: z.string().describe("When to use this layout"),
  html: z.string().describe("Inner HTML of one 1080×1350 slide, with {{field}} placeholders"),
  fields: z.array(TemplateFieldSchema),
});

export const CarouselTemplateSchema = z.object({
  style_summary: z.string().describe("Short description of the visual style, for the user and for later prompts"),
  fonts: z.array(z.string()).describe('Google Fonts families with weights, e.g. "Inter:wght@400;700;900"'),
  css: z.string().describe("All CSS for the slides; .slide is the 1080×1350 root element"),
  layouts: z.array(LayoutSchema),
  slide_count: z.object({
    min: z.number().int().describe("Fewest slides per carousel"),
    max: z.number().int().describe("Most slides per carousel (at most 10)"),
  }),
});
export type CarouselTemplate = z.infer<typeof CarouselTemplateSchema>;
export type Layout = z.infer<typeof LayoutSchema>;

export const SlideFieldValueSchema = z.object({ name: z.string(), value: z.string() });
export const SlideSchema = z.object({
  layout: z.string().describe("Name of the layout to use"),
  fields: z.array(SlideFieldValueSchema).describe("One entry per field of that layout"),
});
export type Slide = z.infer<typeof SlideSchema>;

export const TemplateBuildOutputSchema = z.object({
  template: CarouselTemplateSchema,
  sample_slides: z.array(SlideSchema).describe("A complete example carousel for the brand, using the template"),
});
export type TemplateBuildOutput = z.infer<typeof TemplateBuildOutputSchema>;

export const CandidatesOutputSchema = z.object({
  candidates: z.array(
    z.object({
      title: z.string().describe("Short internal title for the reviewer"),
      angle: z.string().describe("The idea in one or two sentences: hook, angle, why it should work"),
      slides: z.array(SlideSchema),
    }),
  ),
});
export type CandidatesOutput = z.infer<typeof CandidatesOutputSchema>;

export const SlidesTranslationSchema = z.object({
  slides: z.array(z.object({ fields: z.array(SlideFieldValueSchema) })).describe("Same slides, same order, same field names"),
  notes: z.string().describe("Anything the reviewer should know, in English; empty if nothing"),
});
export type SlidesTranslation = z.infer<typeof SlidesTranslationSchema>;

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

export interface PlaybookMedia {
  path: string;
  mime: string;
}

/** Where a playbook's topics come from: its own brief, or one set per active pain point. */
export type TopicSource = "brief" | "audiences";
/** Where a template's look comes from: a carousel to copy, or the brand kit with a design prompt. */
export type LookSource = "reference" | "brand_kit";
/** Which pain points a playbook with topics from audiences covers. */
export type TopicScope = "all" | "audience" | "pain_point";

export interface Playbook {
  id: string;
  owner_id: string;
  brand_id: string;
  name: string;
  format: "carousel";
  prompt: string;
  topic_source: TopicSource;
  topic_scope: TopicScope;
  /** Null with scope "audience" or "pain_point" means the chosen one was deleted. */
  audience_id: string | null;
  pain_point_id: string | null;
  look_source: LookSource;
  reference_media: PlaybookMedia[];
  /** With look_source "brand_kit": what the slides should look and feel like, in plain words. */
  design_prompt: string;
  target_account_ids: string[];
  candidates_per_run: number;
  /** Also make a Reel from every carousel, for Instagram accounts. */
  make_reels: boolean;
  /** The music those Reels get. */
  reel_mood: ReelMood;
  run_days: number[];
  run_time: string;
  timezone: string;
  active: boolean;
  template: CarouselTemplate | null;
  /** What the current template was built from; null means a reference (templates from before this existed). */
  template_look: LookSource | null;
  template_status: TemplateStatus;
  template_error: string | null;
  template_note: string | null;
  template_sample: PlaybookMedia[];
  last_run_on: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface Audience {
  id: string;
  brand_id: string;
  name: string;
  description: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PainPoint {
  id: string;
  brand_id: string;
  audience_id: string;
  description: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export type TopicChoice = Pick<Playbook, "topic_scope" | "audience_id" | "pain_point_id">;
type PointInAudience = Pick<PainPoint, "id" | "audience_id" | "active"> & { audiences: Pick<Audience, "active"> };

/** The pain points a run writes for: the active ones of active audiences that the playbook covers. */
export function coveredPainPoints<T extends PointInAudience>(choice: TopicChoice, points: T[]): T[] {
  const active = points.filter((p) => p.active && p.audiences.active);
  if (choice.topic_scope === "pain_point") return active.filter((p) => p.id === choice.pain_point_id);
  if (choice.topic_scope === "audience") return active.filter((p) => p.audience_id === choice.audience_id);
  return active;
}

/** Why a playbook covers no pain point right now, and what to do about it. */
export function noPainPointsReason(choice: TopicChoice): string {
  if (choice.topic_scope === "pain_point") {
    return choice.pain_point_id
      ? "This playbook's pain point is paused. Activate it (and its audience) on the Audiences page, or pick another one in step 2."
      : "The pain point this playbook wrote for was deleted. Pick another one in step 2.";
  }
  if (choice.topic_scope === "audience") {
    return choice.audience_id
      ? "This playbook's audience is paused or has no active pain points. Change that on the Audiences page, or pick another audience in step 2."
      : "The audience this playbook wrote for was deleted. Pick another one in step 2.";
  }
  return "No active pain points. Add some on the Audiences page, or switch this playbook's topics back to its brief.";
}

/** What a set of candidates is about when the playbook takes its topics from audiences. */
export interface CandidateTopic {
  audience: string;
  audienceDescription: string;
  painPoint: string;
}

// ---------------------------------------------------------------------------
// Filling and rendering
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_]+|asset:[a-z0-9-]+)\s*\}\}/g;

/** Older templates have no field kinds: everything is text. */
export function isScreenshotField(f: { kind?: string }): boolean {
  return f.kind === "screenshot";
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Slide text → HTML: escaped, [[word]] → highlighted span, newlines → <br>. */
export function formatSlideText(value: string): string {
  return escapeHtml(value.trim())
    .replace(/\[\[(.+?)\]\]/g, '<span class="hl">$1</span>')
    .replace(/\r?\n/g, "<br>");
}

/** Plain text of a value (markup removed), for length and wording checks. */
export function plainSlideText(value: string): string {
  return value.replace(/\[\[(.+?)\]\]/g, "$1").trim();
}

export function placeholdersIn(html: string): string[] {
  return [...new Set([...html.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!))];
}

export function fieldValue(slide: Slide, name: string): string {
  return slide.fields.find((f) => f.name === name)?.value ?? "";
}

export interface SlideContext {
  /** 1-based. */
  index: number;
  total: number;
  handle: string;
  brand: string;
  /** Brand-kit files by key, as data: URLs (logos, mockups, screenshots…). */
  assets?: Record<string, string>;
}

/** Inner HTML of one slide: the layout with its placeholders filled. */
export function fillLayout(layout: Layout, slide: Slide, ctx: SlideContext): string {
  const builtins: Record<string, string> = {
    slide_number: String(ctx.index),
    slide_count: String(ctx.total),
    handle: ctx.handle ? `@${ctx.handle.replace(/^@/, "")}` : "",
    brand: ctx.brand,
  };
  const own = new Map(layout.fields.map((f) => [f.name, f]));
  const asset = (key: string) => escapeHtml(ctx.assets?.[key] ?? "");
  return layout.html.replace(PLACEHOLDER_RE, (_m, name: string) => {
    if (name.startsWith("asset:")) return asset(name.slice(6));
    const field = own.get(name);
    if (field && isScreenshotField(field)) return asset(fieldValue(slide, name).trim());
    if (field) return `<span data-field="${name}">${formatSlideText(fieldValue(slide, name))}</span>`;
    if (name in builtins) return escapeHtml(builtins[name]!);
    return "";
  });
}

/** Google Fonts stylesheet URL for the template's families (or null when it uses none). */
export function googleFontsUrl(fonts: string[]): string | null {
  const families = fonts
    .map((f) => f.trim())
    .filter((f) => /^[A-Za-z0-9 ]+(:[A-Za-z0-9@;,.]+)?$/.test(f))
    .map((f) => `family=${f.replace(/ /g, "+")}`);
  return families.length ? `https://fonts.googleapis.com/css2?${families.join("&")}&display=block` : null;
}

/** Made-up address under which the renderer serves a slide's big images and fonts from memory. */
export const SLIDE_FILES_URL = "https://slide-files.invalid/";

/** A full HTML document for one slide, sized exactly 1080×1350. Scripts are stripped. */
export function slideDocument(template: Pick<CarouselTemplate, "fonts" | "css">, innerHtml: string, extraCss = ""): string {
  const fontsUrl = googleFontsUrl(template.fonts);
  const strip = (s: string) => s.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<\/?(iframe|object|embed)[^>]*>/gi, "");
  return `<!doctype html>
<html><head><meta charset="utf-8">
${fontsUrl ? `<link rel="stylesheet" href="${escapeHtml(fontsUrl)}">` : ""}
<style>
html, body { margin: 0; padding: 0; width: ${SLIDE_WIDTH}px; height: ${SLIDE_HEIGHT}px; overflow: hidden; }
*, *::before, *::after { box-sizing: border-box; }
.slide { position: relative; width: ${SLIDE_WIDTH}px; height: ${SLIDE_HEIGHT}px; overflow: hidden; }
img:not([src^="data:"]):not([src^="${SLIDE_FILES_URL}"]) { display: none; }
</style>
${extraCss ? `<style>${extraCss.replace(/<\/style/gi, "")}</style>` : ""}
<style>${strip(template.css).replace(/<\/style/gi, "")}</style>
</head><body><div class="slide">${strip(innerHtml)}</div></body></html>`;
}

/** One HTML document per slide of a carousel. */
export function carouselDocuments(
  template: CarouselTemplate,
  slides: Slide[],
  ctx: Omit<SlideContext, "index" | "total"> & { extraCss?: string },
): string[] {
  const byName = new Map(template.layouts.map((l) => [l.name, l]));
  return slides.map((slide, i) => {
    const layout = byName.get(slide.layout);
    if (!layout) throw new Error(`Unknown layout "${slide.layout}"`);
    return slideDocument(template, fillLayout(layout, slide, { ...ctx, index: i + 1, total: slides.length }), ctx.extraCss);
  });
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Does the text tell people to swipe? Fine on a carousel, but on a Reel a swipe leaves the video.
 * "one swipe at a time" is not an instruction, so only calls to swipe count.
 */
export function asksToSwipe(text: string): boolean {
  return /(^|[.!?…:]\s+|\n\s*)(keep\s+)?swip(e|ing)\b/i.test(text) || /\bswipe\s+(left|through|for|to\s+see|→|➡)/i.test(text);
}

/** Slide numbers (1-based) whose text asks people to swipe. */
export function slidesAskingToSwipe(slides: Slide[]): number[] {
  return slides.flatMap((s, i) => (s.fields.some((f) => asksToSwipe(plainSlideText(f.value))) ? [i + 1] : []));
}

/** Structural problems in a template Claude built (fed back to it for a fix). */
export function validateTemplate(t: CarouselTemplate): SlideIssue[] {
  const issues: SlideIssue[] = [];
  const add = (message: string) => issues.push({ code: "template", message });
  const names = t.layouts.map((l) => l.name);
  if (new Set(names).size !== names.length) add("Layout names must be unique.");
  for (const role of ["hook", "body", "cta"] as const) {
    if (!t.layouts.some((l) => l.role === role)) add(`Add at least one layout with role "${role}".`);
  }
  for (const l of t.layouts) {
    const used = placeholdersIn(l.html);
    for (const f of l.fields) {
      if (!/^[a-z][a-z0-9_]*$/.test(f.name)) add(`Layout "${l.name}": field name "${f.name}" must be lowercase letters, digits, underscores.`);
      if (!used.includes(f.name)) add(`Layout "${l.name}": field "${f.name}" is never used as {{${f.name}}} in its html.`);
      if (!isScreenshotField(f) && !(f.max_chars > 0)) add(`Layout "${l.name}": field "${f.name}" needs a positive max_chars.`);
    }
    for (const p of used) {
      if (p.startsWith("asset:")) continue; // checked against the brand kit
      if (!l.fields.some((f) => f.name === p) && !(BUILTIN_PLACEHOLDERS as readonly string[]).includes(p)) {
        add(`Layout "${l.name}": {{${p}}} is neither one of its fields nor a builtin (${BUILTIN_PLACEHOLDERS.join(", ")}).`);
      }
    }
    if (/<script/i.test(l.html)) add(`Layout "${l.name}": no <script> tags.`);
  }
  if (!t.css.trim()) add("css is empty.");
  if (t.slide_count.min < 2 || t.slide_count.max > CAROUSEL_MAX_SLIDES || t.slide_count.min > t.slide_count.max) {
    add(`slide_count must satisfy 2 ≤ min ≤ max ≤ ${CAROUSEL_MAX_SLIDES}.`);
  }
  return issues;
}

export interface SlideRules {
  bannedClaims: string[];
  glossary: GlossaryTerm[];
  /** For transcreations: the English slide text, to check glossary terms that must carry over. */
  sourceText?: string;
  /** Allowed overshoot of max_chars (1.0 = none). Translations get a little room; the renderer shrinks text to fit. */
  maxCharsSlack?: number;
  /** Screenshot keys a screenshot field may hold (from the brand kit). */
  screenshots?: string[];
  /** The slides also become a Reel, where a swipe leaves the video: no "swipe for more". */
  noSwipe?: boolean;
}

export function slidesText(slides: Slide[]): string {
  return slides.flatMap((s) => s.fields.map((f) => plainSlideText(f.value))).join("\n");
}

/** Problems in a carousel's slide content (layout use, lengths, banned claims, glossary). */
export function validateSlides(template: CarouselTemplate, slides: Slide[], rules: SlideRules): SlideIssue[] {
  const issues: SlideIssue[] = [];
  const byName = new Map(template.layouts.map((l) => [l.name, l]));
  const slack = rules.maxCharsSlack ?? 1;
  const { min, max } = template.slide_count;
  if (slides.length < min || slides.length > Math.min(max, CAROUSEL_MAX_SLIDES)) {
    issues.push({ code: "slide_count", message: `Use ${min}–${Math.min(max, CAROUSEL_MAX_SLIDES)} slides (got ${slides.length}).` });
  }
  slides.forEach((slide, i) => {
    const layout = byName.get(slide.layout);
    const where = `Slide ${i + 1}`;
    if (!layout) {
      issues.push({ code: "unknown_layout", message: `${where}: unknown layout "${slide.layout}"; use one of ${[...byName.keys()].join(", ")}.` });
      return;
    }
    if (i === 0 && layout.role !== "hook") issues.push({ code: "layout_role", message: `${where} must use a "hook" layout.` });
    if (i === slides.length - 1 && slides.length > 1 && layout.role !== "cta") {
      issues.push({ code: "layout_role", message: `${where} (the last) must use a "cta" layout.` });
    }
    if (i > 0 && i < slides.length - 1 && layout.role !== "body") {
      issues.push({ code: "layout_role", message: `${where} must use a "body" layout.` });
    }
    for (const f of layout.fields) {
      if (isScreenshotField(f)) {
        const key = fieldValue(slide, f.name).trim();
        const options = rules.screenshots ?? [];
        if (!options.includes(key)) {
          issues.push({
            code: "screenshot",
            message: options.length
              ? `${where}: "${f.name}" must be the key of one brand-kit screenshot (${options.join(", ")}); got "${key}".`
              : `${where}: "${f.name}" needs a screenshot, but the brand kit has none. Upload screenshots or use a layout without one.`,
          });
        }
        continue;
      }
      const value = plainSlideText(fieldValue(slide, f.name));
      if (!value) issues.push({ code: "empty_field", message: `${where}: "${f.name}" is empty.` });
      const limit = Math.floor(f.max_chars * slack);
      if ([...value].length > limit) {
        issues.push({ code: "field_too_long", message: `${where}: "${f.name}" has ${[...value].length} characters; at most ${limit} fit.` });
      }
    }
  });
  if (rules.noSwipe) {
    for (const n of slidesAskingToSwipe(slides)) {
      issues.push({ code: "swipe", message: `Slide ${n}: don't ask people to swipe; these slides also become a Reel. Tease the next slide instead.` });
    }
  }
  const text = slidesText(slides);
  for (const claim of rules.bannedClaims) {
    if (containsPhrase(text, claim)) issues.push({ code: "banned_claim", message: `Contains banned claim "${claim}".` });
  }
  for (const g of rules.glossary) {
    if (rules.sourceText && !containsPhrase(rules.sourceText, g.term)) continue;
    if (!rules.sourceText && !containsPhrase(text, g.term)) continue;
    if (g.translation) {
      if (!containsPhrase(text, g.translation) && !containsPhrase(text, g.term)) {
        issues.push({ code: "glossary_missing", message: `"${g.term}" must be rendered as "${g.translation}".` });
      }
    } else if (!text.includes(g.term)) {
      issues.push({ code: "glossary_translated", message: `"${g.term}" must appear verbatim (do not translate or change its casing).` });
    }
  }
  return issues;
}

/** Merge a translation's field values onto the master slides (keeps layouts and field names). */
export function applyTranslation(master: Slide[], t: SlidesTranslation): Slide[] {
  if (t.slides.length !== master.length) throw new Error(`Translation has ${t.slides.length} slides; expected ${master.length}`);
  return master.map((s, i) => ({
    layout: s.layout,
    fields: s.fields.map((f) => ({ name: f.name, value: t.slides[i]!.fields.find((x) => x.name === f.name)?.value ?? "" })),
  }));
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

/**
 * The local date (YYYY-MM-DD) a playbook should run for at `now`, or null if it is not due:
 * it must be active, today must be one of its run days, the local time must be past run_time,
 * and it must not have run today already.
 */
export function playbookDueDate(
  p: Pick<Playbook, "active" | "run_days" | "run_time" | "timezone" | "last_run_on" | "template_status">,
  now: Date,
): string | null {
  if (!p.active || p.template_status !== "approved") return null;
  const tz = isValidTimeZone(p.timezone) ? p.timezone : "UTC";
  const ymd = formatInTimeZone(now, tz, "yyyy-MM-dd");
  const hm = formatInTimeZone(now, tz, "HH:mm");
  const dow = Number(formatInTimeZone(now, tz, "i")) % 7; // ISO 1=Mon..7=Sun → 0=Sun
  if (p.run_days.length > 0 && !p.run_days.includes(dow)) return null;
  if (hm < p.run_time) return null;
  if (p.last_run_on && p.last_run_on >= ymd) return null;
  return ymd;
}
