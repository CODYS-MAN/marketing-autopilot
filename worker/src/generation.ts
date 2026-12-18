import {
  type Account,
  assignSlots,
  type Brand,
  type Brief,
  glossaryForLocale,
  type GlossaryTermRow,
  isMasterLocale,
  type PostingSlot,
  SLOT_HOLDING_STATUSES,
  type Variant,
  variantKindFor,
} from "@ma/core";
import type { CopyContext, CopyResult, Copywriter, ImageInput } from "./copywriter";
import { audit, type Db } from "./db";
import { log } from "./log";

export interface GenerationConfig {
  slotLeadMinutes: number;
  slotMinGapMinutes: number;
}

/** Thrown for problems retrying won't fix (bad input); the job fails immediately. */
export class PermanentJobError extends Error {}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Claude API per-image limit for base64
const MAX_IMAGES_TO_MODEL = 4;

async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  if (data === null) throw new PermanentJobError(`${what}: not found`);
  return data;
}

/** What Claude looks at: the images of the post, or for a reel the frames taken from its video. */
async function loadImages(db: Db, brief: Brief): Promise<ImageInput[]> {
  const out: ImageInput[] = [];
  const pictures = brief.media_kind === "video" ? (brief.frames ?? []) : brief.media.filter((x) => x.kind === "image");
  for (const m of pictures.slice(0, MAX_IMAGES_TO_MODEL)) {
    const { data, error } = await db.storage.from("media").download(m.path);
    if (error || !data) {
      log.warn("could not download image for captioning", { path: m.path, error: error?.message });
      continue;
    }
    if (data.size > MAX_IMAGE_BYTES) {
      log.warn("image too large to send to Claude; captioning from notes only", { path: m.path, size: data.size });
      continue;
    }
    out.push({ mediaType: "image/jpeg", base64: Buffer.from(await data.arrayBuffer()).toString("base64") });
  }
  return out;
}

function copyContext(brand: Brand, glossary: GlossaryTermRow[], brief: Brief, locale: string): CopyContext {
  return {
    brand,
    glossary: glossaryForLocale(glossary, locale),
    mediaKind: brief.media_kind,
    briefTitle: brief.title,
    briefNotes: brief.notes,
  };
}

function warningsOf(r: CopyResult): string[] {
  const w = r.issues.map((i) => i.message);
  if (r.output.notes) w.unshift(`Writer note: ${r.output.notes}`);
  return w;
}

/**
 * The slot already given to this account by another candidate of the same playbook run.
 * Candidates are alternatives for one post, so they share its slot.
 */
async function siblingSlot(db: Db, brief: Brief, accountId: string): Promise<Date | null> {
  if (!brief.candidate_group) return null;
  const { data } = await db
    .from("variants")
    .select("scheduled_at, briefs!inner(candidate_group)")
    .eq("account_id", accountId)
    .eq("briefs.candidate_group", brief.candidate_group)
    .neq("brief_id", brief.id)
    .not("scheduled_at", "is", null)
    .limit(1);
  const at = (data?.[0] as { scheduled_at?: string } | undefined)?.scheduled_at;
  return at ? new Date(at) : null;
}

async function takenSlots(db: Db, accountId: string): Promise<Date[]> {
  const rows = await must(
    db
      .from("variants")
      .select("scheduled_at")
      .eq("account_id", accountId)
      .not("scheduled_at", "is", null)
      .in("status", SLOT_HOLDING_STATUSES as string[]),
    "load taken slots",
  );
  return (rows as { scheduled_at: string }[]).map((r) => new Date(r.scheduled_at));
}

/**
 * generate_captions: English master (top model) → per-locale transcreation
 * (cheaper model) → one pending_review variant per target account, auto-slotted.
 * Idempotent: accounts that already have a variant for this brief are skipped,
 * so a retry after a crash only does the remaining work.
 */
export async function handleGenerateCaptions(
  db: Db,
  writer: Copywriter,
  cfg: GenerationConfig,
  payload: { brief_id: string },
  now: () => Date = () => new Date(),
): Promise<void> {
  const brief = await must<Brief>(db.from("briefs").select("*").eq("id", payload.brief_id).maybeSingle(), "load brief");
  const brand = await must<Brand>(
    db.from("brands").select("*").eq("id", brief.brand_id).maybeSingle(),
    "load brand",
  );
  const glossary = await must<GlossaryTermRow[]>(
    db.from("glossary_terms").select("*").eq("brand_id", brand.id),
    "load glossary",
  );
  const accounts = await must<Account[]>(
    // Any member of the brand may have connected the account; scope by brand, not creator.
    db.from("accounts").select("*").eq("brand_id", brief.brand_id).in("id", brief.target_account_ids),
    "load accounts",
  );
  if (accounts.length === 0) throw new PermanentJobError("Brief has no valid target accounts");
  if (brief.media.length === 0) throw new PermanentJobError("Brief has no media");

  // 1. English master (persisted so retries and regenerations reuse it).
  let master = brief.master;
  if (!master) {
    const images = await loadImages(db, brief);
    const r = await writer.writeMaster({ ...copyContext(brand, glossary, brief, "en-US"), images });
    master = { caption: r.output.caption, hashtags: r.output.hashtags, notes: r.output.notes };
    await must(db.from("briefs").update({ master }).eq("id", brief.id).select("id").single(), "save master");
    if (r.issues.length) log.warn("master caption still has issues", { brief: brief.id, issues: r.issues });
  }

  const existing = await must<{ account_id: string }[]>(
    db.from("variants").select("account_id").eq("brief_id", brief.id),
    "load existing variants",
  );
  const done = new Set(existing.map((v) => v.account_id));

  // 2. One transcreation per distinct locale.
  const byLocale = new Map<string, CopyResult>();
  const masterResult: CopyResult = {
    output: { caption: master.caption, hashtags: master.hashtags, notes: master.notes ?? "" },
    issues: [],
    attempts: 0,
  };

  for (const account of accounts) {
    if (done.has(account.id)) continue;
    const locale = account.locale;
    // One caption per network and language: TikTok captions are rewritten from the English master.
    const key = `${account.platform}:${locale}`;
    let result = byLocale.get(key);
    if (!result) {
      if (account.platform === "tiktok") {
        result = await writer.writeTikTok({ ...copyContext(brand, glossary, brief, locale), locale, master });
      } else {
        result = isMasterLocale(locale)
          ? masterResult
          : await writer.transcreate({ ...copyContext(brand, glossary, brief, locale), locale, master });
      }
      byLocale.set(key, result);
    }

    // 3. Auto-slot into the account's next free posting slot (candidates of one run share theirs).
    const shared = await siblingSlot(db, brief, account.id);
    const [slot] = shared
      ? [shared]
      : assignSlots(
          {
            slots: account.slots as PostingSlot[],
            timeZone: account.timezone,
            taken: await takenSlots(db, account.id),
            after: now(),
            leadMinutes: cfg.slotLeadMinutes,
            minGapMinutes: cfg.slotMinGapMinutes,
          },
          1,
        );
    const warnings = warningsOf(result);
    if (!slot) warnings.push("No free posting slot in the next 90 days — pick a time manually.");

    // Playbook briefs have slides rendered per locale; uploads post the same media everywhere.
    const media = brief.locale_media?.[locale]?.length ? brief.locale_media[locale]! : brief.media;
    const { error } = await db.from("variants").insert({
      owner_id: brief.owner_id,
      brief_id: brief.id,
      account_id: account.id,
      locale,
      platform: account.platform,
      kind: variantKindFor(media),
      caption: result.output.caption,
      hashtags: result.output.hashtags,
      media,
      cover_path: brief.cover_path ?? null,
      status: "pending_review",
      scheduled_at: slot?.toISOString() ?? null,
      warnings,
    });
    if (error && !error.message.includes("duplicate key")) throw new Error(`insert variant: ${error.message}`);
  }

  await db.from("briefs").update({ status: "ready", error: null }).eq("id", brief.id);
  await audit(db, { owner_id: brief.owner_id, action: "captions_generated", entity: "brief", entity_id: brief.id });
}

/** regenerate_variant: rewrite one variant's caption with the reviewer's note. */
export async function handleRegenerateVariant(
  db: Db,
  writer: Copywriter,
  payload: { variant_id: string; note?: string },
): Promise<void> {
  const variant = await must<Variant>(db.from("variants").select("*").eq("id", payload.variant_id).maybeSingle(), "load variant");
  if (variant.status !== "draft") {
    log.info("variant no longer awaiting regeneration; skipping", { variant: variant.id, status: variant.status });
    return;
  }
  const brief = await must<Brief>(db.from("briefs").select("*").eq("id", variant.brief_id).maybeSingle(), "load brief");
  const brand = await must<Brand>(db.from("brands").select("*").eq("id", brief.brand_id).maybeSingle(), "load brand");
  const glossary = await must<GlossaryTermRow[]>(db.from("glossary_terms").select("*").eq("brand_id", brand.id), "load glossary");
  const note = payload.note ?? variant.regen_note ?? undefined;
  const previous = { caption: variant.caption, hashtags: variant.hashtags };
  const ctx = copyContext(brand, glossary, brief, variant.locale);

  let result: CopyResult;
  if (variant.platform === "tiktok" && brief.master) {
    result = await writer.writeTikTok({ ...ctx, locale: variant.locale, master: brief.master, note, previous });
  } else if (isMasterLocale(variant.locale) || !brief.master) {
    const images = await loadImages(db, brief);
    result = await writer.writeMaster({ ...ctx, images, note, previous });
  } else {
    result = await writer.transcreate({ ...ctx, locale: variant.locale, master: brief.master, note, previous });
  }

  await must(
    db
      .from("variants")
      .update({
        caption: result.output.caption,
        hashtags: result.output.hashtags,
        warnings: warningsOf(result),
        status: "pending_review",
        error: null,
      })
      .eq("id", variant.id)
      .eq("status", "draft")
      .select("id")
      .maybeSingle(),
    "save regenerated variant",
  );
  await audit(db, {
    owner_id: variant.owner_id,
    action: "variant_regenerated",
    entity: "variant",
    entity_id: variant.id,
    data: { note: note ?? null },
  });
}

/** Called when a generation job has exhausted its retries. */
export async function markGenerationFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type === "generate_captions" && typeof payload.brief_id === "string") {
    await db.from("briefs").update({ status: "failed", error: message }).eq("id", payload.brief_id);
  }
  if (type === "regenerate_variant" && typeof payload.variant_id === "string") {
    await db
      .from("variants")
      .update({ status: "failed", error: `Regeneration failed: ${message}` })
      .eq("id", payload.variant_id)
      .eq("status", "draft");
  }
}
