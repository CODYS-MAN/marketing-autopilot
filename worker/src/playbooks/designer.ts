import type Anthropic from "@anthropic-ai/sdk";
import {
  BUILTIN_PLACEHOLDERS,
  type Brand,
  type CandidateTopic,
  type CandidatesOutput,
  CandidatesOutputSchema,
  CAROUSEL_MAX_SLIDES,
  type CarouselTemplate,
  type GlossaryTerm,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideIssue,
  SlidesTranslationSchema,
  slidesText,
  type TemplateBuildOutput,
  TemplateBuildOutputSchema,
  applyTranslation,
  hasVisualKit,
  isScreenshotField,
  type KitForPrompt,
  kitTemplateIssues,
  usableScreenshotKeys,
  VISUAL_KIT_RULES,
  validateSlides,
  validateTemplate,
  visualKitPrompt,
} from "@ma/core";
import type { z } from "zod";
import type { StructuredStream } from "../claude";

export interface DesignerModels {
  /** Templates and slide copy. */
  master: string;
  /** Per-locale slide transcreation. */
  localize: string;
}

export interface ImageRef {
  label: string;
  block: Anthropic.ImageBlockParam;
}

type BrandFacts = Pick<Brand, "name" | "product_facts" | "voice" | "banned_claims" | "cta" | "app_store_url">;

function brandBlock(b: BrandFacts): string {
  return `<brand name="${b.name}">
<product_facts>
${b.product_facts || "(not provided)"}
</product_facts>
<voice>
${b.voice || "(not provided)"}
</voice>
<call_to_action>${b.cta || "(not provided)"}</call_to_action>
<banned_claims>${b.banned_claims.length ? b.banned_claims.map((c) => `"${c}"`).join(", ") : "(none)"}</banned_claims>
</brand>`;
}

function glossaryBlock(glossary: GlossaryTerm[]): string {
  if (glossary.length === 0) return "(none)";
  return glossary
    .map((g) => (g.translation ? `- "${g.term}" → always "${g.translation}"` : `- "${g.term}" → never translate; keep exactly as written`))
    .join("\n");
}

function issuesText(issues: SlideIssue[]): string {
  return issues.map((i) => `- ${i.message}`).join("\n");
}

/** Call, validate, and feed problems back until the output is clean (or attempts run out). */
export async function validatedCall<T extends z.ZodType>(
  call: StructuredStream,
  req: { model: string; system: string; first: Anthropic.MessageParam; schema: T; effort?: "medium" | "high" },
  check: (out: z.infer<T>) => SlideIssue[],
  maxAttempts = 3,
): Promise<{ output: z.infer<T>; issues: SlideIssue[] }> {
  const messages: Anthropic.MessageParam[] = [req.first];
  let output!: z.infer<T>;
  let issues: SlideIssue[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    output = await call({ model: req.model, system: req.system, messages: [...messages], schema: req.schema, effort: req.effort });
    issues = check(output);
    if (issues.length === 0) break;
    messages.push({ role: "assistant", content: JSON.stringify(output) });
    messages.push({ role: "user", content: `That output has these problems:\n${issuesText(issues)}\n\nReturn the complete corrected output.` });
  }
  return { output, issues };
}

// ---------------------------------------------------------------------------
// Template from a reference carousel, or from the brand kit and a design prompt
// ---------------------------------------------------------------------------

/** How a template may use images and fonts: only CSS without a kit, only kit assets with one. */
function assetContract(kit: KitForPrompt | null | undefined): string {
  if (!hasVisualKit(kit)) {
    return `- Fonts: Google Fonts only, listed in "fonts" as "Family:wght@400;700" entries. Pick the closest match to each typeface in the reference.
- Static HTML and CSS only: no <script>, no external images or URLs. Build decorations with CSS (shapes, gradients, borders, shadows), inline SVG, or emoji.`;
  }
  const uploaded = !!kit.visual.typography.font_asset_id;
  return `- Fonts: ${
    kit.visual.typography.family
      ? uploaded
        ? `the brand font "${kit.visual.typography.family}" is already loaded; use it by name and leave it out of "fonts" (add Google Fonts only for a second typeface the kit allows).`
        : `use the brand font "${kit.visual.typography.family}" from Google Fonts (list it in "fonts" as "${kit.visual.typography.family}:wght@400;700;800" with the weights you use).`
      : `Google Fonts only, listed in "fonts" as "Family:wght@400;700" entries.`
  }
- Static HTML and CSS only: no <script> and no external URLs. Images come only from the brand kit (see brand_kit_rules); build anything else (shapes, dividers, backgrounds) with CSS in kit colors.`;
}

function kitBlock(kit: KitForPrompt | null | undefined): string {
  return hasVisualKit(kit) ? `\n${visualKitPrompt(kit)}\n\n${VISUAL_KIT_RULES}\n` : "";
}

/** How to design without a carousel to copy. */
const DESIGN_FROM_KIT = `<design_direction>
There is no reference carousel: you design the look yourself, from the brand kit and the design prompt in the request. The design prompt says what the slides should look and feel like. The brand kit decides which colors, fonts, logos and images exist, and wins where the two disagree.
- Commit to one clear visual idea that runs through every layout (a way of using the main color, a type treatment, a recurring shape, a way of framing the app screens). Avoid the generic look: a centered headline and a paragraph on a flat background.
- People read this on a phone, at about a third of its size. The kit's text sizes are often meant for app screens: keep their proportions, weights and spacing, but scale them up. No headline under 72px, and nothing people need to read under 32px.
- One dominant element per slide, margins of at least 72px, and one grid that all layouts share, so swiping feels like one piece.
- The hook must stop the scroll and look bolder than the slides after it. Give the body layouts different structures (a big statement, a list or steps, a comparison, an app screen), not one structure with small changes. The cta makes the next step obvious.
- If the kit has app screenshots, at least one layout shows one large enough to recognise, in a device mockup if the kit has one.
- Every decoration has a job. Leave out shapes, gradients and icons that only fill space.
</design_direction>`;

export function templateSystemPrompt(brand: BrandFacts, kit?: KitForPrompt | null, fromKit = false): string {
  return `You are a senior social media designer. ${
    fromKit
      ? `You design a reusable HTML/CSS slide template for Instagram carousels for ${brand.name}, from its brand kit and a design prompt, so new carousels can be made in the same visual style every day.`
      : `You turn a reference Instagram carousel into a reusable HTML/CSS slide template for ${brand.name}, so new carousels can be made in the same visual style every day.`
  } A human approves the template before it is used.

${brandBlock(brand)}

<template_contract>
- Every slide is the element <div class="slide">, exactly ${SLIDE_WIDTH}×${SLIDE_HEIGHT} px (Instagram 4:5). A layout's "html" is the inner HTML of that div. Put all styling in "css"; you may style .slide itself.
- Text reaches a slide only through {{field}} placeholders. Make each placeholder the only content of its own element, e.g. <h1 class="title">{{headline}}</h1>. That element is the text box: give it a fixed width and a fixed or maximum height. The renderer shrinks a box's font size (down to 70%) until the text fits, and flags text that still doesn't.
- Built-in placeholders, usable in any layout: ${BUILTIN_PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")} ({{handle}} renders as @handle).
- Writers can wrap words in [[double brackets]] to emphasise them; they render as <span class="hl">…</span>. Style .hl ${fromKit ? "as a clear emphasis that suits the design" : "to match how the reference emphasises words"} (colour, marker background, underline, weight).
${assetContract(kit)}
- 3–6 layouts: at least one "hook" (first slide), one "body" (middle slides) and one "cta" (last slide). ${fromKit ? "Choose the kinds of slides the playbook brief needs" : "Mirror the kinds of slides the reference uses"} (e.g. numbered tip, list, quote, before/after, big statement).
- Field max_chars: how many characters fit at the designed font size. Calibrate them honestly; writers will be held to them.
- slide_count: ${fromKit ? "what the playbook brief needs (5–7 suits most)" : "based on the reference's length"}, between 2 and ${CAROUSEL_MAX_SLIDES}.
- sample_slides: one complete example carousel for ${brand.name} that follows the playbook brief and shows off the layouts.${hasVisualKit(kit) ? " Screenshot fields hold a screenshot key from the brand kit." : ""}
</template_contract>
${kitBlock(kit)}

${fromKit ? DESIGN_FROM_KIT : matchingBlock(kit)}`;
}

function matchingBlock(kit?: KitForPrompt | null): string {
  return `<matching>
${hasVisualKit(kit) ? "Where the reference and the brand kit disagree (colors, fonts, logo), the brand kit wins: take the reference's layout, rhythm and hierarchy, in the brand's colors, fonts and assets.\n" : ""}Match the reference's look closely: background colours or gradients, typography (typefaces, weights, sizes, case, letter-spacing, line-height), alignment, margins and grid, how emphasis is drawn, slide numbers or progress markers, where the handle or branding sits, and decorative elements. Base every choice on the reference; where it shows nothing, stay simple and consistent with what it does show. Do not copy the reference's words, logos, photos, people or brand names; all text comes from fields.
</matching>`;
}

export interface TemplateBuildInput {
  brand: BrandFacts;
  playbookPrompt: string;
  /** The carousel to copy; empty when the look comes from the brand kit. */
  references: ImageRef[];
  /** Set (possibly empty) when the look comes from the brand kit instead of a reference. */
  designPrompt?: string;
  note?: string | null;
  previous?: CarouselTemplate | null;
  /** The brand's visual kit, and images Claude should see from it (logos, references, layout previews). */
  kit?: KitForPrompt | null;
  kitImages?: ImageRef[];
}

function checkBuild(out: TemplateBuildOutput, brand: BrandFacts, kit?: KitForPrompt | null): SlideIssue[] {
  const issues = [...validateTemplate(out.template), ...(hasVisualKit(kit) ? kitTemplateIssues(out.template, kit) : [])];
  if (issues.length) return issues;
  const screenshots = kit ? usableScreenshotKeys(kit) : [];
  return validateSlides(out.template, out.sample_slides, { bannedClaims: brand.banned_claims, glossary: [], screenshots }).map((i) => ({
    ...i,
    message: `sample_slides: ${i.message}`,
  }));
}

function designPromptBlock(input: TemplateBuildInput): string {
  return input.designPrompt === undefined ? "" : `\n<design_prompt>\n${input.designPrompt || "(none: use your own judgement, guided by the brand kit)"}\n</design_prompt>\n`;
}

export async function buildTemplate(call: StructuredStream, models: DesignerModels, input: TemplateBuildInput) {
  const fromKit = input.designPrompt !== undefined;
  const content: Anthropic.ContentBlockParam[] = [];
  for (const r of input.references) {
    content.push({ type: "text", text: r.label }, r.block);
  }
  for (const r of input.kitImages ?? []) content.push({ type: "text", text: r.label }, r.block);
  content.push({
    type: "text",
    text: `${
      fromKit
        ? `${input.kitImages?.length ? "The images above are from the brand kit. " : ""}Design the look from the brand kit and this design prompt.`
        : `The images above are the reference carousel, in order (${input.references.length} slides).`
    }
${designPromptBlock(input)}
<playbook_brief>
${input.playbookPrompt || "(none)"}
</playbook_brief>
${input.previous ? `\n<previous_template>\n${JSON.stringify(input.previous)}\n</previous_template>` : ""}
${input.note ? `\n<reviewer_note>${input.note}</reviewer_note>\nThe reviewer saw the previous template and asked for the change above. Keep what they didn't mention.` : ""}

Build the template and the sample carousel.`,
  });
  return validatedCall(
    call,
    { model: models.master, system: templateSystemPrompt(input.brand, input.kit, fromKit), first: { role: "user", content }, schema: TemplateBuildOutputSchema, effort: "high" },
    (out) => checkBuild(out, input.brand, input.kit),
  );
}

export interface TemplateRefineInput extends TemplateBuildInput {
  current: TemplateBuildOutput;
  rendered: ImageRef[];
  /** Fields that still overflowed, per rendered slide (1-based). */
  overflow: { slide: number; fields: string[] }[];
}

/** Second pass: Claude sees its template rendered next to the reference and corrects it. */
export async function refineTemplate(call: StructuredStream, models: DesignerModels, input: TemplateRefineInput) {
  const fromKit = input.designPrompt !== undefined;
  const content: Anthropic.ContentBlockParam[] = fromKit ? [] : [{ type: "text", text: "Reference carousel:" }];
  for (const r of input.references) content.push({ type: "text", text: r.label }, r.block);
  for (const r of input.kitImages ?? []) content.push({ type: "text", text: r.label }, r.block);
  content.push({ type: "text", text: "Your template, rendered by headless Chrome with your sample slides:" });
  for (const r of input.rendered) content.push({ type: "text", text: r.label }, r.block);
  const overflow = input.overflow.filter((o) => o.fields.length);
  content.push({
    type: "text",
    text: `<current_output>
${JSON.stringify(input.current)}
</current_output>
${overflow.length ? `\nText that did not fit even after shrinking: ${overflow.map((o) => `slide ${o.slide}: ${o.fields.join(", ")}`).join("; ")}.` : ""}
${designPromptBlock(input)}<playbook_brief>
${input.playbookPrompt || "(none)"}
</playbook_brief>
${input.note ? `<reviewer_note>${input.note}</reviewer_note>` : ""}

${
      fromKit
        ? "Look at your rendered slides the way a strict art director would, at phone size. Check each one against the design prompt, the brand kit and the design direction: is the idea clear and carried through every slide, is the hook bold enough, is anything small, cramped, empty, misaligned, hard to read, cut off or overflowing, are screenshots and logos placed cleanly? Fix every weakness in the template"
        : "Compare your rendered slides with the reference, slide by slide: layout and spacing, font sizes and weights, colours, alignment, emphasis, decorations, and anything cut off or overflowing. Fix every visible difference in the template"
    } (adjust max_chars if boxes are smaller or larger than you assumed), and return the complete corrected template and sample slides.`,
  });
  return validatedCall(
    call,
    { model: models.master, system: templateSystemPrompt(input.brand, input.kit, fromKit), first: { role: "user", content }, schema: TemplateBuildOutputSchema, effort: "high" },
    (out) => checkBuild(out, input.brand, input.kit),
  );
}

// ---------------------------------------------------------------------------
// Daily candidates
// ---------------------------------------------------------------------------

export function templateGuide(t: CarouselTemplate): string {
  return `<template style="${t.style_summary.replace(/"/g, "'")}">
Slides per carousel: ${t.slide_count.min}–${Math.min(t.slide_count.max, CAROUSEL_MAX_SLIDES)}. The first slide uses a "hook" layout, the last a "cta" layout, the rest "body" layouts.
${t.layouts
  .map(
    (l) => `<layout name="${l.name}" role="${l.role}">
${l.description}
${l.fields
  .map((f) =>
    isScreenshotField(f)
      ? `- ${f.name} (screenshot): the key of one brand-kit screenshot that fits this slide — ${f.description}`
      : `- ${f.name} (at most ${f.max_chars} characters): ${f.description}`,
  )
  .join("\n")}
</layout>`,
  )
  .join("\n")}
</template>`;
}

/** The screenshots a writer can choose from, when the template has screenshot fields. */
function screenshotChoices(t: CarouselTemplate, kit?: KitForPrompt | null): string {
  if (!kit || !t.layouts.some((l) => l.fields.some(isScreenshotField))) return "";
  const shots = kit.assets.filter((a) => a.kind === "screenshot" && a.storage_path && a.meta.outdated !== true);
  if (!shots.length) return "\n<screenshots>(none uploaded: avoid layouts with screenshot fields)</screenshots>\n";
  const a = (x: unknown) => String(x ?? "").replace(/"/g, "'");
  return `\n<screenshots note="Real app screens. For a screenshot field, write exactly one key. Pick the screen that shows what the slide says; respect use_when / avoid_when.">
${shots.map((s) => `<screenshot key="${s.key}" name="${a(s.label)}" category="${a(s.meta.category)}"${s.meta.useWhen ? ` use_when="${a(s.meta.useWhen)}"` : ""}${s.meta.avoidWhen ? ` avoid_when="${a(s.meta.avoidWhen)}"` : ""}>${a(s.meta.description)}</screenshot>`).join("\n")}
</screenshots>\n`;
}

export function candidatesSystemPrompt(brand: BrandFacts, glossary: GlossaryTerm[], playbookPrompt: string, t: CarouselTemplate, kit?: KitForPrompt | null): string {
  return `You write Instagram carousels for ${brand.name}. Each day you propose several candidate carousels; a human picks one and approves it before anything is posted.

${brandBlock(brand)}

<playbook_brief>
${playbookPrompt || "(none)"}
</playbook_brief>

${templateGuide(t)}
${screenshotChoices(t, kit)}
<rules>
- Only state things supported by the product facts. Never use the banned claims, in any wording.
- Write every field in English (en-US); other languages are made from it later.
- Stay within each field's character limit; short, punchy slide text reads best.
- Emphasise one or two key words per slide with [[double brackets]] where it helps; never the whole text.
- No hashtags, links or emoji-only fields on slides. The last slide carries the call to action.
- The first slide must stop the scroll: a specific promise, question or surprising fact.
</rules>

<glossary>
${glossaryBlock(glossary)}
</glossary>`;
}

export interface CandidatesInput {
  brand: BrandFacts;
  glossary: GlossaryTerm[];
  playbookPrompt: string;
  template: CarouselTemplate;
  count: number;
  date: string;
  /** Recent posts from this playbook (for a topic: about the same pain point), to avoid repeats. */
  recent: { title: string; angle: string }[];
  /** Set when the playbook takes its topics from audiences: every candidate is about this. */
  topic?: CandidateTopic;
  kit?: KitForPrompt | null;
  /** The slides are also published as a Reel that pages through them. */
  reels?: boolean;
}

export function candidatesRequest(input: Pick<CandidatesInput, "count" | "date" | "recent" | "topic" | "reels">): string {
  const n = `${input.count} candidate carousel${input.count === 1 ? "" : "s"}`;
  const ask = input.topic
    ? `Write ${n} for ${input.date}, all for this audience and this pain point:

<topic>
<audience>${input.topic.audience}</audience>
<who_they_are>${input.topic.audienceDescription || "(no description)"}</who_they_are>
<pain_point>${input.topic.painPoint}</pain_point>
</topic>

Each candidate should make this audience feel understood: name the pain the way they would say it, then show a concrete way out that the product facts support. Give every candidate a clearly different angle on this pain point (a story, a myth to bust, a how-to, a surprising fact…), so the reviewer has a real choice.`
    : `Write ${n} for ${input.date}. Each candidate takes a clearly different angle or topic, so the reviewer has a real choice.`;
  const recent = input.recent.length
    ? `\n\nRecent carousels${input.topic ? " about this pain point" : " from this playbook"} (don't repeat their angle or hook):\n${input.recent
        .map((r) => `- ${r.title}: ${r.angle}`)
        .join("\n")}`
    : "";
  const reels = input.reels
    ? `\n\nEach carousel is also published as a Reel: a video that pages through the same slides, a few seconds each. Never ask people to swipe, because on a Reel that skips to someone else's video; tease the next slide instead ("Here's the plan."). Keep each slide quick to read, with the point in its headline.`
    : "";
  return ask + reels + recent;
}

export async function writeCandidates(call: StructuredStream, models: DesignerModels, input: CandidatesInput) {
  const first: Anthropic.MessageParam = { role: "user", content: candidatesRequest(input) };
  const rules = { bannedClaims: input.brand.banned_claims, glossary: input.glossary, screenshots: input.kit ? usableScreenshotKeys(input.kit) : [], noSwipe: input.reels };
  return validatedCall(
    call,
    {
      model: models.master,
      system: candidatesSystemPrompt(input.brand, input.glossary, input.playbookPrompt, input.template, input.kit),
      first,
      schema: CandidatesOutputSchema,
      effort: "high",
    },
    (out: CandidatesOutput) => {
      const issues: SlideIssue[] = [];
      if (out.candidates.length !== input.count) issues.push({ code: "count", message: `Return exactly ${input.count} candidates.` });
      out.candidates.forEach((c, i) =>
        validateSlides(input.template, c.slides, rules).forEach((x) => issues.push({ ...x, message: `Candidate ${i + 1}: ${x.message}` })),
      );
      return issues;
    },
  );
}

// ---------------------------------------------------------------------------
// Slide transcreation
// ---------------------------------------------------------------------------

export interface TranscreateSlidesInput {
  brand: BrandFacts;
  glossary: GlossaryTerm[];
  template: CarouselTemplate;
  locale: string;
  master: Slide[];
  kit?: KitForPrompt | null;
}

/** Screenshot fields aren't translated: they keep the master's screenshot. */
function keepScreenshots(template: CarouselTemplate, master: Slide[], slides: Slide[]): Slide[] {
  const shotFields = new Map(template.layouts.map((l) => [l.name, new Set(l.fields.filter(isScreenshotField).map((f) => f.name))]));
  return slides.map((s, i) => ({
    layout: s.layout,
    fields: s.fields.map((f) => (shotFields.get(s.layout)?.has(f.name) ? { name: f.name, value: master[i]!.fields.find((m) => m.name === f.name)?.value ?? "" } : f)),
  }));
}

/** Room translations get over max_chars; the renderer shrinks text a little to fit. */
const TRANSLATION_SLACK = 1.15;

export async function transcreateSlides(call: StructuredStream, models: DesignerModels, input: TranscreateSlidesInput) {
  const limits = new Map(input.template.layouts.map((l) => [l.name, new Map(l.fields.filter((f) => !isScreenshotField(f)).map((f) => [f.name, f.max_chars]))]));
  const source = input.master.map((s, i) => ({
    slide: i + 1,
    fields: s.fields.filter((f) => limits.get(s.layout)?.has(f.name)).map((f) => ({ name: f.name, max_chars: limits.get(s.layout)?.get(f.name) ?? 100, value: f.value })),
  }));
  const translated = (out: z.infer<typeof SlidesTranslationSchema>) => keepScreenshots(input.template, input.master, applyTranslation(input.master, out));
  const system = `You transcreate Instagram carousel slides for ${input.brand.name}. A human reviews them before posting.

${brandBlock(input.brand)}

<glossary>
${glossaryBlock(input.glossary)}
</glossary>`;
  const first: Anthropic.MessageParam = {
    role: "user",
    content: `Transcreate these slides for the ${input.locale} audience. Keep the meaning, hook and call to action, but make it read as if a native ${input.locale} creator wrote it. Follow the glossary exactly. Keep [[double brackets]] around the equivalent emphasised words. Stay within each field's max_chars. Return the same number of slides with the same field names.

<slides locale="en-US">
${JSON.stringify(source, null, 1)}
</slides>`,
  };
  const { output, issues } = await validatedCall(
    call,
    { model: models.localize, system, first, schema: SlidesTranslationSchema, effort: "medium" },
    (out) => {
      if (out.slides.length !== input.master.length) return [{ code: "count", message: `Return exactly ${input.master.length} slides.` }];
      return validateSlides(input.template, translated(out), {
        bannedClaims: input.brand.banned_claims,
        glossary: input.glossary,
        sourceText: slidesText(input.master),
        maxCharsSlack: TRANSLATION_SLACK,
        screenshots: input.kit ? usableScreenshotKeys(input.kit) : undefined,
      });
    },
  );
  return { slides: translated(output), notes: output.notes, issues };
}
