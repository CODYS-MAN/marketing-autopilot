import {
  type Account,
  type Brand,
  type Brief,
  type GlossaryTermRow,
  type MediaItem,
  type ReelFiles,
  slideSeconds,
  slidesAskingToSwipe,
  type Variant,
} from "@ma/core";
import type { CopyResult, Copywriter } from "./copywriter";
import { audit, type Db } from "./db";
import { copyContext, type GenerationConfig, must, nextSlot, PermanentJobError, warningsOf } from "./generation";
import { withLock } from "./locks";
import { log } from "./log";
import { type MusicDeps, type ReelSound, soundFor } from "./music";

export interface ReelDeps extends MusicDeps {
  /** Lazy so a missing API key only fails the jobs that need Claude. */
  writer: () => Copywriter;
  cfg: GenerationConfig;
  /** Runs before the first video, e.g. to close the slide browser: a small server can't hold both. */
  freeMemory?: () => Promise<void>;
}

/**
 * The brief's carousel posts on Instagram that are still in play; a Reel is made for each. When a
 * person asked for the Reel, a carousel that was rejected everywhere still counts.
 */
async function carouselPosts(db: Db, briefId: string, requested: boolean): Promise<Variant[]> {
  const all = await must<Variant[]>(
    db
      .from("variants")
      .select("*")
      .eq("brief_id", briefId)
      .eq("platform", "instagram")
      .eq("kind", "carousel")
      .order("created_at"),
    "load carousel posts",
  );
  const inPlay = all.filter((v) => v.status !== "rejected");
  return inPlay.length === 0 && requested ? all : inPlay;
}

async function downloadSlides(db: Db, media: MediaItem[]): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const m of media) {
    const { data, error } = await db.storage.from("media").download(m.path);
    if (error || !data) throw new Error(`download ${m.path}: ${error?.message ?? "no data"}`);
    out.push(Buffer.from(await data.arrayBuffer()));
  }
  return out;
}

/**
 * make_reel: a carousel's slides → one video per language → a Reel per Instagram account, waiting
 * for review with its own caption and slot. A retry keeps finished videos and existing Reels.
 */
export async function handleMakeReel(deps: ReelDeps, payload: { brief_id: string; requested?: boolean }, now: () => Date = () => new Date()): Promise<void> {
  const { db } = deps;
  const requested = payload.requested ?? false;
  const brief = await must<Brief>(db.from("briefs").select("*").eq("id", payload.brief_id).maybeSingle(), "load brief");
  if (brief.reel_status !== "making") {
    log.info("no Reel asked for; skipping", { brief: brief.id, status: brief.reel_status });
    return;
  }
  if (brief.media_kind !== "carousel") throw new PermanentJobError("Only a carousel can be turned into a Reel");
  let posts = await carouselPosts(db, brief.id, requested);
  if (posts.length === 0) {
    // Usually: another candidate of the run was picked before this Reel's turn came.
    await must(db.from("briefs").update({ reel_status: null, reel_error: null }).eq("id", brief.id).select("id").single(), "clear Reel");
    log.info("carousel rejected or not on Instagram; no Reel made", { brief: brief.id });
    return;
  }

  // 1. The videos: one per language, saved as they finish.
  const files: Record<string, ReelFiles> = { ...brief.reel_media };
  const made = new Map<string, ReelFiles>();
  let freed = false;
  // One piece of music for all languages, by number of slides. Chosen when the first video is made.
  const sounds = new Map<number, ReelSound>();
  for (const post of posts) {
    if (files[post.locale]) continue;
    if (post.media.some((m) => m.kind !== "image")) throw new PermanentJobError("A Reel can only be made from picture slides, and this carousel has a video in it");
    // Uploaded carousels use the same slides in every language, so they share one video.
    const key = post.media.map((m) => m.path).join("|");
    let reel = made.get(key);
    if (!reel) {
      const slides = await downloadSlides(db, post.media);
      if (!freed) await deps.freeMemory?.();
      freed = true;
      const sound = sounds.get(slides.length) ?? (await soundFor(deps, brief, slides.map((_, i) => slideSeconds(brief.slides?.[i]))));
      sounds.set(slides.length, sound);
      const started = Date.now();
      const video = await deps.maker.make(slides, sound.stays, sound.audio);
      // A new name every time: Instagram and browsers may have cached an earlier version.
      const base = `${brief.owner_id}/${brief.id}/reel/${post.locale}-${started}`;
      for (const [path, body, contentType] of [
        [`${base}.mp4`, video.mp4, "video/mp4"],
        [`${base}.jpg`, video.cover, "image/jpeg"],
      ] as const) {
        const { error } = await db.storage.from("media").upload(path, body, { contentType, upsert: true });
        if (error) throw new Error(`upload ${path}: ${error.message}`);
      }
      reel = { video: `${base}.mp4`, cover: `${base}.jpg`, seconds: video.seconds, track: sound.track, stays: sound.stays };
      made.set(key, reel);
      log.info("reel made", { brief: brief.id, locale: post.locale, seconds: video.seconds, mb: +(video.mp4.length / 1e6).toFixed(1), took_ms: Date.now() - started });
    }
    files[post.locale] = reel;
    await must(db.from("briefs").update({ reel_media: files }).eq("id", brief.id).select("id").single(), "save Reel");
  }

  // 2. A Reel post per account, with a caption per language.
  const brand = await must<Brand>(db.from("brands").select("*").eq("id", brief.brand_id).maybeSingle(), "load brand");
  const glossary = await must<GlossaryTermRow[]>(db.from("glossary_terms").select("*").eq("brand_id", brand.id), "load glossary");
  const captions = new Map<string, CopyResult>();
  // Check again: making the videos takes minutes, and the carousel may have been rejected meanwhile.
  posts = await carouselPosts(db, brief.id, requested);
  const existing = await must<{ account_id: string }[]>(db.from("variants").select("account_id").eq("brief_id", brief.id).eq("kind", "reel"), "load Reels");
  const done = new Set(existing.map((v) => v.account_id));
  const swipe = slidesAskingToSwipe(brief.slides ?? []);
  const noSound = [...sounds.values()].find((s) => s.note)?.note;
  for (const post of posts) {
    const reel = files[post.locale];
    if (done.has(post.account_id) || !reel) continue;
    const account = await must<Account>(db.from("accounts").select("*").eq("id", post.account_id).maybeSingle(), "load account");
    let caption = captions.get(post.locale);
    if (!caption) {
      const master = brief.master ?? { caption: post.caption, hashtags: post.hashtags };
      caption = await deps.writer().writeReel({ ...copyContext(brand, glossary, brief, post.locale), locale: post.locale, master });
      captions.set(post.locale, caption);
    }
    // A Reel someone asked for isn't an alternative to the run's other candidates: it gets its own time.
    // Jobs run side by side: take the slot and save the post before the next one looks for a slot.
    await withLock(`slots:${account.id}`, async () => {
      const slot = await nextSlot(db, brief, account, "reel", deps.cfg, now(), { share: !requested });
      const warnings = warningsOf(caption);
      if (swipe.length) warnings.unshift(`Slide ${swipe.join(", ")} asks people to swipe. On a Reel, a swipe skips to someone else's video.`);
      if (noSound) warnings.push(noSound);
      if (!slot) warnings.push("No free posting slot in the next 90 days — pick a time manually.");
      const { error } = await db.from("variants").insert({
        owner_id: brief.owner_id,
        brief_id: brief.id,
        account_id: account.id,
        locale: post.locale,
        platform: "instagram",
        kind: "reel",
        caption: caption.output.caption,
        hashtags: caption.output.hashtags,
        media: [{ path: reel.video, mime: "video/mp4", kind: "video" }],
        cover_path: reel.cover,
        status: "pending_review",
        scheduled_at: slot?.toISOString() ?? null,
        warnings,
      });
      if (error && !error.message.includes("duplicate key")) throw new Error(`insert Reel: ${error.message}`);
    });
  }
  await must(db.from("briefs").update({ reel_status: "ready", reel_error: null }).eq("id", brief.id).select("id").single(), "finish Reel");
  await audit(db, { owner_id: brief.owner_id, action: "reel_made", entity: "brief", entity_id: brief.id, data: { locales: Object.keys(files) } });
}

/** Called when a make_reel job has exhausted its retries. */
export async function markReelFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "make_reel" || typeof payload.brief_id !== "string") return;
  await db.from("briefs").update({ reel_status: "failed", reel_error: message }).eq("id", payload.brief_id).eq("reel_status", "making");
}
