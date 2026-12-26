import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  type Brand,
  type CaptionIssue,
  type CaptionOutput,
  CaptionOutputSchema,
  type GlossaryTerm,
  IG_LIMITS,
  normalizeHashtags,
  screenshotLink,
  validateCaption,
} from "@ma/core";

/** One image passed to Claude so it can describe what is actually in the post. */
export interface ImageInput {
  mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  base64: string;
}

export interface CopyContext {
  brand: Pick<Brand, "name" | "product_facts" | "voice" | "banned_claims" | "cta" | "app_store_url" | "default_hashtags">;
  glossary: GlossaryTerm[];
  mediaKind: "image" | "carousel" | "video";
  briefTitle: string;
  briefNotes: string;
  /** Default Instagram. */
  platform?: "instagram" | "tiktok";
}

export interface MasterRequest extends CopyContext {
  images: ImageInput[];
  /** Reviewer feedback when regenerating. */
  note?: string;
  previous?: Pick<CaptionOutput, "caption" | "hashtags">;
}

export interface TranscreateRequest extends CopyContext {
  locale: string;
  master: Pick<CaptionOutput, "caption" | "hashtags">;
  note?: string;
  previous?: Pick<CaptionOutput, "caption" | "hashtags">;
}

/** A TikTok caption in `locale`, written from the English master. */
export interface TikTokRequest extends CopyContext {
  locale: string;
  master: Pick<CaptionOutput, "caption" | "hashtags">;
  note?: string;
  previous?: Pick<CaptionOutput, "caption" | "hashtags">;
}

/** The caption for the Reel made from a carousel, in `locale`, written from the English master. */
export type ReelRequest = TranscreateRequest;

export interface CopyResult {
  output: CaptionOutput;
  /** Issues still present after the last attempt (shown to the reviewer as warnings). */
  issues: CaptionIssue[];
  attempts: number;
}

/** The single model call the copywriter needs; swapped for a fake in tests. */
export type StructuredCall = (args: {
  model: string;
  system: string;
  messages: Anthropic.MessageParam[];
}) => Promise<CaptionOutput>;

export class ModelRefusalError extends Error {}

export function anthropicStructuredCall(client: Anthropic): StructuredCall {
  return async ({ model, system, messages }) => {
    const response = await client.messages.parse({
      model,
      max_tokens: 16000,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages,
      output_config: { format: zodOutputFormat(CaptionOutputSchema) },
    });
    if (response.stop_reason === "refusal") {
      throw new ModelRefusalError(`Model declined the request (${response.stop_details?.category ?? "no category"})`);
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("Model output was cut off (max_tokens)");
    }
    if (!response.parsed_output) {
      throw new Error("Model returned no parseable output");
    }
    return response.parsed_output;
  };
}

function glossaryBlock(glossary: GlossaryTerm[]): string {
  if (glossary.length === 0) return "(none)";
  return glossary
    .map((g) =>
      g.translation
        ? `- "${g.term}" → always "${g.translation}"${g.locale ? ` (${g.locale})` : ""}`
        : `- "${g.term}" → never translate; keep exactly as written`,
    )
    .join("\n");
}

/** Stable per-brand system prompt (cached). Per-request details go in the user turn. */
export function buildSystemPrompt(ctx: CopyContext): string {
  const b = ctx.brand;
  const tiktok = ctx.platform === "tiktok";
  return `You write ${tiktok ? "TikTok" : "Instagram"} captions for ${b.name}. Every caption is reviewed by a human before it is posted.

<brand>
<product_facts>
${b.product_facts || "(not provided)"}
</product_facts>
<voice>
${b.voice || "(not provided)"}
</voice>
<call_to_action>${b.cta || "(not provided)"}</call_to_action>
<app_store_link>${b.app_store_url ?? "(none)"}</app_store_link>
<default_hashtags>${b.default_hashtags.join(" ") || "(none)"}</default_hashtags>
</brand>

<rules>
- Only state things supported by the product facts. Ad and post claims must match what the App Store listing says.
- Never use these claims or phrases, in any language: ${b.banned_claims.length ? b.banned_claims.map((c) => `"${c}"`).join(", ") : "(none listed)"}.
${tiktok ? tiktokRules(b) : instagramRules(b)}
- Put hashtags only in the "hashtags" array (no leading #, letters/digits/underscore only), never in the caption body.
</rules>

<glossary>
${glossaryBlock(ctx.glossary)}
</glossary>`;
}

/** Nothing in a caption can be tapped, but people can open a link from a screenshot of it. */
const screenshotRule = (link: string, line: string) =>
  `Viewers can screenshot the caption and open the link from the screenshot. So right after the first line, ${line}, then put this link alone on the next line, exactly as written: ${link}
- Paste no other URL. Everything else goes below the link.`;

/** Instagram's bio link can be tapped, so its captions offer both ways. */
const INSTAGRAM_LINK_LINE = "Get the app from the link in the BIO, or take a screenshot and tap this link:";

const instagramRules = (b: CopyContext["brand"]) => `- Instagram limits: caption plus hashtags at most ${IG_LIMITS.captionMaxChars} characters; at most ${IG_LIMITS.hashtagsMax} hashtags in total. Aim for 3–12 well-chosen hashtags.
- Links in Instagram captions are not clickable. ${
    b.app_store_url
      ? `${screenshotRule(
          screenshotLink(b.app_store_url)!,
          `write this line: "${INSTAGRAM_LINK_LINE}" (word for word in English; in other languages, the same thing as a native speaker would say it, with BIO in capitals)`,
        )}
- That line is the call to action. Don't add another one or mention the bio again.`
      : `Point to "link in bio" instead of pasting a URL.`
  }
- Start with a hook that works in the first 125 characters, since Instagram truncates there.`;

/** A small TikTok account has no link people can tap, not even in its bio: they open it from a screenshot. */
const tiktokRules = (b: CopyContext["brand"]) => `- TikTok style: short and spoken, like the creator talking to camera. 1–3 short lines besides the link; no long paragraphs.
- The first line is the hook and, on photo posts, the post's title: at most 90 characters, no hashtags.
- Caption plus hashtags at most 2200 characters. Use 3–6 hashtags that people on TikTok actually search (topic + niche + one broad one).
- Nothing on TikTok can be tapped, neither a URL in the caption nor one in the bio. Never write "link in bio", even if the call to action or the caption you start from does. ${
    b.app_store_url
      ? screenshotRule(
          screenshotLink(b.app_store_url)!,
          "keep the offer in one short line that also tells them to take a screenshot and tap the link in it (in the caption's language)",
        )
      : `Paste no URL. Keep the offer and name ${b.name}, without saying where to tap.`
  }`;

function describeMedia(ctx: CopyContext, imageCount: number): string {
  const kind =
    ctx.mediaKind === "video"
      ? imageCount
        ? `a Reel (vertical video). You can't watch it, but ${imageCount} frames from it are attached, in order from start to end; use them with the creator's notes to know what the viewer sees.`
        : "a Reel (vertical video). You cannot see the video; rely on the creator's notes."
      : ctx.mediaKind === "carousel"
        ? `a carousel post${imageCount ? `; the first ${imageCount} slide(s) are attached` : ""}.`
        : "a single image post (attached).";
  return `The post is ${kind}`;
}

function feedbackBlock(note?: string, previous?: Pick<CaptionOutput, "caption" | "hashtags">): string {
  if (!note && !previous) return "";
  return `
<revision>
${previous ? `<previous_caption>\n${previous.caption}\n</previous_caption>\n<previous_hashtags>${previous.hashtags.join(" ")}</previous_hashtags>` : ""}
${note ? `<reviewer_note>${note}</reviewer_note>\nRewrite the caption to address the reviewer's note.` : ""}
</revision>`;
}

export function buildMasterMessage(req: MasterRequest): Anthropic.MessageParam {
  const content: Anthropic.ContentBlockParam[] = req.images.map((img) => ({
    type: "image",
    source: { type: "base64", media_type: img.mediaType, data: img.base64 },
  }));
  content.push({
    type: "text",
    text: `Write the English (en-US) master caption for this post. Other languages will be transcreated from it.

${describeMedia(req, req.images.length)}

<brief>
<title>${req.briefTitle || "(untitled)"}</title>
<creator_notes>
${req.briefNotes || "(none)"}
</creator_notes>
</brief>
${feedbackBlock(req.note, req.previous)}`,
  });
  return { role: "user", content };
}

export function buildTranscreateMessage(req: TranscreateRequest): Anthropic.MessageParam {
  return {
    role: "user",
    content: `Transcreate this Instagram caption for the ${req.locale} audience.

Transcreate, don't translate literally: keep the meaning, hook and call to action, but make it read as if a native ${req.locale} creator wrote it. Use the idioms, tone and spelling of ${req.locale}. Pick hashtags people in that market actually search (mix local-language and a few global ones); don't just translate the English hashtags. Follow the glossary exactly.

${describeMedia(req, 0)}

<master_caption locale="en-US">
${req.master.caption}
</master_caption>
<master_hashtags>${req.master.hashtags.join(" ")}</master_hashtags>
<creator_notes>${req.briefNotes || "(none)"}</creator_notes>
${feedbackBlock(req.note, req.previous)}

Write the "notes" field in English.`,
  };
}

export function buildTikTokMessage(req: TikTokRequest): Anthropic.MessageParam {
  const english = req.locale.toLowerCase().startsWith("en");
  return {
    role: "user",
    content: `Write the TikTok caption for this post${english ? "" : ` in ${req.locale}, as a native ${req.locale} creator would write it (transcreate, don't translate literally; follow the glossary exactly)`}.

Start from the Instagram master caption below: keep its message and call to action, but rewrite it for TikTok. ${
      req.mediaKind === "video" ? "It's a video post: the caption sits under the video." : "It's a TikTok photo post: the first line becomes the title (at most 90 characters)."
    } Pick hashtags people search on TikTok${english ? "" : ` in that market`}.

${describeMedia(req, 0)}

<master_caption locale="en-US">
${req.master.caption}
</master_caption>
<master_hashtags>${req.master.hashtags.join(" ")}</master_hashtags>
<creator_notes>${req.briefNotes || "(none)"}</creator_notes>
${feedbackBlock(req.note, req.previous)}

Write the "notes" field in English.`,
  };
}

export function buildReelMessage(req: ReelRequest): Anthropic.MessageParam {
  const english = req.locale.toLowerCase().startsWith("en");
  return {
    role: "user",
    content: `Write the Instagram caption for a Reel${english ? "" : ` in ${req.locale}, as a native ${req.locale} creator would write it (transcreate, don't translate literally; follow the glossary exactly)`}.

The Reel is a silent video that pages through the slides of a carousel we also post. Start from the carousel's caption below: keep its message and call to action, but write it fresh for a Reel. Reel viewers see only the first line, so open with a different hook that makes sense on its own, and keep the whole caption to 2–5 short lines besides the link. Don't mention slides, pages, carousels or swiping. Pick 3–8 hashtags people search${english ? "" : " in that market"}.

<carousel_caption locale="en-US">
${req.master.caption}
</carousel_caption>
<carousel_hashtags>${req.master.hashtags.join(" ")}</carousel_hashtags>
<creator_notes>${req.briefNotes || "(none)"}</creator_notes>
${feedbackBlock(req.note, req.previous)}

Write the "notes" field in English.`,
  };
}

function issuesFeedback(issues: CaptionIssue[]): string {
  return `Your caption breaks these rules:\n${issues.map((i) => `- ${i.message}`).join("\n")}\n\nReturn a corrected version.`;
}

/**
 * Call the model, validate against IG limits / banned claims / glossary, and
 * retry with the specific problems fed back. After `maxAttempts`, return the
 * last output with its remaining issues (the reviewer sees them as warnings).
 */
export async function writeValidated(
  call: StructuredCall,
  args: { model: string; system: string; first: Anthropic.MessageParam; sourceText?: string },
  rules: { bannedClaims: string[]; glossary: GlossaryTerm[]; linkLine?: string | null; platform?: "instagram" | "tiktok"; tiktokPhoto?: boolean },
  maxAttempts = 3,
): Promise<CopyResult> {
  const messages: Anthropic.MessageParam[] = [args.first];
  let last: CaptionOutput | undefined;
  let issues: CaptionIssue[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const raw = await call({ model: args.model, system: args.system, messages: [...messages] });
    last = { ...raw, hashtags: normalizeHashtags(raw.hashtags) };
    issues = validateCaption(last, { ...rules, sourceText: args.sourceText });
    if (issues.length === 0) return { output: last, issues, attempts: attempt };
    messages.push({ role: "assistant", content: JSON.stringify(raw) });
    messages.push({ role: "user", content: issuesFeedback(issues) });
  }
  return { output: last!, issues, attempts: maxAttempts };
}

export class Copywriter {
  constructor(
    private readonly call: StructuredCall,
    private readonly models: { master: string; localize: string },
  ) {}

  writeMaster(req: MasterRequest): Promise<CopyResult> {
    return writeValidated(
      this.call,
      { model: this.models.master, system: buildSystemPrompt(req), first: buildMasterMessage(req) },
      { bannedClaims: req.brand.banned_claims, glossary: req.glossary, linkLine: screenshotLink(req.brand.app_store_url) },
    );
  }

  transcreate(req: TranscreateRequest): Promise<CopyResult> {
    return writeValidated(
      this.call,
      {
        model: this.models.localize,
        system: buildSystemPrompt(req),
        first: buildTranscreateMessage(req),
        sourceText: req.master.caption,
      },
      { bannedClaims: req.brand.banned_claims, glossary: req.glossary, linkLine: screenshotLink(req.brand.app_store_url) },
    );
  }

  writeReel(req: ReelRequest): Promise<CopyResult> {
    return writeValidated(
      this.call,
      {
        model: req.locale.toLowerCase().startsWith("en") ? this.models.master : this.models.localize,
        system: buildSystemPrompt(req),
        first: buildReelMessage(req),
        sourceText: req.master.caption,
      },
      { bannedClaims: req.brand.banned_claims, glossary: req.glossary, linkLine: screenshotLink(req.brand.app_store_url) },
    );
  }

  writeTikTok(req: TikTokRequest): Promise<CopyResult> {
    const ctx = { ...req, platform: "tiktok" as const };
    return writeValidated(
      this.call,
      {
        // The master model for English, the cheaper one for other languages (as for Instagram).
        model: req.locale.toLowerCase().startsWith("en") ? this.models.master : this.models.localize,
        system: buildSystemPrompt(ctx),
        first: buildTikTokMessage(ctx),
        sourceText: req.master.caption,
      },
      { bannedClaims: req.brand.banned_claims, glossary: req.glossary, platform: "tiktok", tiktokPhoto: req.mediaKind !== "video", linkLine: screenshotLink(req.brand.app_store_url) },
    );
  }
}
