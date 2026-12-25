"use server";
import {
  type Account,
  type Brand,
  type Brief,
  canChangeMusic,
  canTransition,
  EDITABLE_STATUSES,
  isInTikTokInbox,
  fromLocalInputValue,
  normalizeHashtags,
  parseTikTokOptions,
  type TikTokCreatorInfo,
  type TikTokPostOptions,
  tiktokOptionIssues,
  tiktokPostKind,
  type Variant,
} from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { checkCaption, freeSlotFor } from "@/lib/review";
import { createAdminClient } from "@/lib/supabase/server";
import { creatorInfo } from "@/lib/tiktok";

export type ActionResult = { ok?: string; error?: string };

const Edit = z.object({
  id: z.string().uuid(),
  caption: z.string().max(5000),
  hashtags: z.string().max(5000),
  slot: z.string().optional(), // datetime-local in the account's timezone
});

type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function load(ctx: Ctx, id: string) {
  const { data: v } = await ctx.supabase.from("variants").select("*").eq("id", id).maybeSingle<Variant>();
  if (!v) throw new Error("Variant not found");
  const { data: a } = await ctx.supabase.from("accounts").select("*").eq("id", v.account_id).maybeSingle<Account>();
  if (!a) throw new Error("Account not found");
  return { v, a };
}

function parseEdit(form: FormData) {
  return Edit.parse({
    id: form.get("id"),
    caption: form.get("caption") ?? "",
    hashtags: form.get("hashtags") ?? "",
    slot: form.get("slot") || undefined,
  });
}

/** TikTok post settings from the review form (present only on TikTok variants). */
function tiktokOptionsFrom(form: FormData): TikTokPostOptions | null {
  if (form.get("tt_present") !== "1") return null;
  if (form.get("tt_mode") === "draft") return parseTikTokOptions({ mode: "draft" });
  const on = (k: string) => form.get(k) === "on";
  const privacy = String(form.get("tt_privacy") ?? "");
  return parseTikTokOptions({
    privacy_level: privacy || null,
    allow_comment: on("tt_comment"),
    allow_duet: on("tt_duet"),
    allow_stitch: on("tt_stitch"),
    commercial: on("tt_commercial"),
    your_brand: on("tt_commercial") && on("tt_your_brand"),
    branded_content: on("tt_commercial") && on("tt_branded"),
    is_aigc: on("tt_aigc"),
    consent: on("tt_consent"),
  });
}

/** Apply caption/hashtag/slot edits (if any) and return the updated variant. */
async function applyEdits(ctx: Ctx, form: FormData): Promise<{ v: Variant; a: Account }> {
  const e = parseEdit(form);
  const { v, a } = await load(ctx, e.id);
  const hashtags = normalizeHashtags(e.hashtags.split(/[\s,]+/));
  const patch: Partial<Variant> = {};
  if (e.caption !== v.caption) patch.caption = e.caption;
  if (hashtags.join(" ") !== v.hashtags.join(" ")) patch.hashtags = hashtags;
  if (e.slot) {
    const at = fromLocalInputValue(e.slot, a.timezone);
    if (!at) throw new Error("Invalid date/time");
    if (at.toISOString() !== (v.scheduled_at ? new Date(v.scheduled_at).toISOString() : null)) patch.scheduled_at = at.toISOString();
  }
  const tt = v.platform === "tiktok" ? tiktokOptionsFrom(form) : null;
  if (tt && JSON.stringify(tt) !== JSON.stringify(parseTikTokOptions(v.platform_options))) patch.platform_options = tt;
  if (Object.keys(patch).length === 0) return { v, a };
  if (!EDITABLE_STATUSES.includes(v.status)) throw new Error(`A ${v.status} variant can't be edited; unschedule it first`);
  const { issues } = await checkCaption(ctx.supabase, { ...v, ...patch }, ctx.brand as Brand);
  patch.warnings = issues.map((i) => i.message);
  const { data, error } = await ctx.supabase.from("variants").update(patch).eq("id", v.id).select("*").single<Variant>();
  if (error) throw new Error(error.message);
  await ctx.supabase.from("audit_log").insert({ action: "variant_edited", entity: "variant", entity_id: v.id, data: { fields: Object.keys(patch) } });
  return { v: data, a };
}

async function approveOne(ctx: Ctx, v: Variant, a: Account): Promise<string | null> {
  if (v.status !== "pending_review" && v.status !== "failed") return `Can't approve a ${v.status} variant`;
  if (a.status !== "connected") return `@${a.handle} needs to be reconnected first`;
  if (v.kind === "reel") {
    const { data: b } = await ctx.supabase.from("briefs").select("reel_music_changing").eq("id", v.brief_id).maybeSingle();
    if (b?.reel_music_changing) return "The Reel's music is still being changed. Try again in a moment";
  }
  const { blocking } = await checkCaption(ctx.supabase, v, ctx.brand as Brand);
  if (blocking.length) return blocking.map((i) => i.message).join(" ");
  const options = parseTikTokOptions(v.platform_options);
  if (a.platform === "tiktok" && options.mode === "direct") {
    // TikTok's rules: the person's settings must fit what the creator can do right now.
    let info: TikTokCreatorInfo;
    try {
      info = await creatorInfo(a);
    } catch (e) {
      return `Couldn't check the TikTok account: ${(e as Error).message}`;
    }
    const issues = tiktokOptionIssues(options, info, { kind: tiktokPostKind(v.kind), audited: serverEnv.tiktokAudited() });
    if (issues.length) return issues.join(" ");
  }

  // Slot must be in the future; otherwise take the next free one.
  let at = v.scheduled_at ? new Date(v.scheduled_at) : null;
  if (!at || at.getTime() < Date.now() + 60_000) {
    at = await freeSlotFor(ctx.supabase, a, v.id);
    if (!at) return "No free posting slot; set a time manually";
  }
  // Every path to `scheduled` goes through `approved` (a failed variant is re-reviewed first).
  const steps: Variant["status"][] = v.status === "failed" ? ["pending_review", "approved", "scheduled"] : ["approved", "scheduled"];
  let from: Variant["status"] = v.status;
  for (const to of steps) {
    if (!canTransition(from, to)) return `Can't move ${from} → ${to}`;
    const patch: Partial<Variant> = { status: to, scheduled_at: at.toISOString(), error: null };
    const { error } = await ctx.supabase.from("variants").update(patch).eq("id", v.id).eq("status", from);
    if (error) return error.message;
    from = to;
  }
  await ctx.supabase.from("audit_log").insert({ action: "variant_approved", entity: "variant", entity_id: v.id, data: { scheduled_at: at.toISOString() } });
  return null;
}

/** For the review panel: what TikTok lets this creator do right now. */
export async function getTikTokCreatorInfo(variantId: string): Promise<{ info?: TikTokCreatorInfo; audited?: boolean; error?: string }> {
  try {
    const ctx = await requireBrand();
    const { a } = await load(ctx, z.string().uuid().parse(variantId));
    if (a.platform !== "tiktok") return { error: "Not a TikTok account" };
    return { info: await creatorInfo(a), audited: serverEnv.tiktokAudited() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function saveVariant(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    await applyEdits(ctx, form);
    refresh();
    return { ok: "Saved" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function approveVariant(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const { v, a } = await applyEdits(ctx, form);
    const err = await approveOne(ctx, v, a);
    refresh();
    if (err) return { error: err };
    return { ok: parseTikTokOptions(v.platform_options).mode === "draft" ? "Approved. The draft goes to your TikTok inbox at the scheduled time." : "Approved and scheduled" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function approveAll(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireBrand();
  const briefId = z.string().uuid().parse(form.get("brief_id"));
  const { data: variants } = await ctx.supabase.from("variants").select("*").eq("brief_id", briefId).eq("status", "pending_review").returns<Variant[]>();
  const errors: string[] = [];
  let ok = 0;
  for (const v of variants ?? []) {
    const { data: a } = await ctx.supabase.from("accounts").select("*").eq("id", v.account_id).maybeSingle<Account>();
    const err = a ? await approveOne(ctx, v, a) : "account missing";
    if (err) errors.push(`@${a?.handle ?? "?"} (${v.locale}): ${err}`);
    else ok++;
  }
  refresh();
  if (errors.length) return { error: `Approved ${ok}. Not approved: ${errors.join(" · ")}` };
  return { ok: ok ? `Approved ${ok} variant${ok === 1 ? "" : "s"}` : "Nothing to approve" };
}

export async function regenerateVariant(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const id = z.string().uuid().parse(form.get("id"));
    const note = z.string().trim().max(2000).parse(form.get("note") ?? "");
    const { v } = await load(ctx, id);
    if (!canTransition(v.status, "draft")) return { error: `Can't regenerate a ${v.status} variant` };
    const { error } = await ctx.supabase.from("variants").update({ status: "draft", regen_note: note || null }).eq("id", id).eq("status", v.status);
    if (error) return { error: error.message };
    const { error: jobErr } = await ctx.supabase
      .from("jobs")
      .insert({ owner_id: ctx.user.id, type: "regenerate_variant", payload: { variant_id: id, note: note || undefined }, max_attempts: 3 });
    if (jobErr) return { error: jobErr.message };
    await ctx.supabase.from("audit_log").insert({ action: "variant_regenerate_requested", entity: "variant", entity_id: id, data: { note } });
    refresh();
    return { ok: "Regenerating…" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

async function simpleTransition(form: FormData, to: Variant["status"], action: string): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const id = z.string().uuid().parse(form.get("id"));
    const { v } = await load(ctx, id);
    if (!canTransition(v.status, to)) return { error: `Can't move ${v.status} → ${to}` };
    const { error } = await ctx.supabase.from("variants").update({ status: to }).eq("id", id).eq("status", v.status);
    if (error) return { error: error.message };
    await ctx.supabase.from("audit_log").insert({ action, entity: "variant", entity_id: id });
    refresh();
    return { ok: "Done" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function rejectVariant(_prev: ActionResult, form: FormData) {
  return simpleTransition(form, "rejected", "variant_rejected");
}

/** Pull a scheduled/approved variant back into review (cancels its publish job). */
export async function unscheduleVariant(_prev: ActionResult, form: FormData) {
  return simpleTransition(form, "pending_review", "variant_unscheduled");
}

/**
 * A draft in the TikTok inbox: the person says whether they posted it. Publish results are
 * server-managed, so this writes with the service role after `load` checked access to the post.
 */
async function settleDraft(form: FormData, posted: boolean): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const { v } = await load(ctx, z.string().uuid().parse(form.get("id")));
    if (!isInTikTokInbox(v)) return { error: "This post isn't waiting in the TikTok inbox any more" };
    const patch: Partial<Variant> = posted
      ? { status: "published", published_at: new Date().toISOString(), error: null }
      : {
          status: "failed",
          error: "You marked this draft as not posted. Delete it in TikTok, then approve again to send a new one.",
          remote_container_id: null,
          draft_sent_at: null,
        };
    const { data, error } = await createAdminClient()
      .from("variants")
      .update(patch)
      .eq("id", v.id)
      .eq("status", "publishing")
      .not("draft_sent_at", "is", null)
      .select("id")
      .maybeSingle();
    if (error) return { error: error.message };
    if (!data) return { error: "This post isn't waiting in the TikTok inbox any more" };
    await ctx.supabase
      .from("audit_log")
      .insert({ action: posted ? "variant_draft_marked_posted" : "variant_draft_marked_not_posted", entity: "variant", entity_id: v.id });
    refresh();
    return { ok: "Done" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function markDraftPosted(_prev: ActionResult, form: FormData) {
  return settleDraft(form, true);
}

export async function markDraftNotPosted(_prev: ActionResult, form: FormData) {
  return settleDraft(form, false);
}

/**
 * Pick one candidate of a playbook run: approve all its variants (every account/locale)
 * and reject the other candidates' variants that are still waiting for review.
 */
export async function pickCandidate(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const briefId = z.string().uuid().parse(form.get("brief_id"));
    const { data: brief } = await ctx.supabase.from("briefs").select("id, candidate_group").eq("id", briefId).maybeSingle();
    if (!brief?.candidate_group) return { error: "This brief isn't a playbook candidate" };
    const { data: variants } = await ctx.supabase
      .from("variants")
      .select("*")
      .eq("brief_id", briefId)
      .in("status", ["pending_review", "failed"])
      .returns<Variant[]>();
    if (!variants?.length) return { error: "Nothing left to approve on this candidate" };
    const errors: string[] = [];
    let ok = 0;
    for (const v of variants) {
      const { data: a } = await ctx.supabase.from("accounts").select("*").eq("id", v.account_id).maybeSingle<Account>();
      const err = a ? await approveOne(ctx, v, a) : "account missing";
      if (err) errors.push(`@${a?.handle ?? "?"} (${v.locale}): ${err}`);
      else ok++;
    }
    if (ok > 0) {
      const { data: siblings } = await ctx.supabase.from("briefs").select("id").eq("candidate_group", brief.candidate_group).neq("id", briefId);
      const ids = (siblings ?? []).map((b) => b.id as string);
      if (ids.length) {
        await ctx.supabase.from("variants").update({ status: "rejected" }).in("brief_id", ids).eq("status", "pending_review");
      }
      await ctx.supabase.from("audit_log").insert({
        action: "candidate_picked",
        entity: "brief",
        entity_id: briefId,
        data: { candidate_group: brief.candidate_group, rejected_briefs: ids },
      });
    }
    refresh();
    if (errors.length) return { error: `Approved ${ok}. Not approved: ${errors.join(" · ")}` };
    return { ok: `Picked. ${ok} post${ok === 1 ? "" : "s"} scheduled; the other candidates were rejected.` };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Ask the worker for a Reel of a carousel's slides. It comes back as an extra post to review. */
export async function makeReel(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const briefId = z.string().uuid().parse(form.get("brief_id"));
    const { data: brief } = await ctx.supabase
      .from("briefs")
      .select("id, media_kind, reel_status, status, variants(kind, platform, status, media)")
      .eq("id", briefId)
      .maybeSingle<Pick<Brief, "id" | "media_kind" | "reel_status" | "status"> & { variants: Pick<Variant, "kind" | "platform" | "status" | "media">[] }>();
    if (!brief || brief.media_kind !== "carousel") return { error: "Only a carousel can be turned into a Reel" };
    if (brief.reel_status === "making" || brief.reel_status === "ready") return { error: "This carousel already has a Reel" };
    // A rejected carousel is fine: then only the Reel is posted.
    const posts = brief.variants.filter((v) => v.kind === "carousel" && v.platform === "instagram");
    if (posts.length === 0) return { error: "This carousel isn't for an Instagram account, and Reels only go to Instagram" };
    if (posts.some((v) => v.media.some((m) => m.kind !== "image"))) return { error: "This carousel has a video in it; a Reel can only be made from pictures" };
    const { data: claimed, error } = await ctx.supabase
      .from("briefs")
      .update({ reel_status: "making", reel_error: null })
      .eq("id", briefId)
      .or("reel_status.is.null,reel_status.eq.failed")
      .select("id")
      .maybeSingle();
    if (error) return { error: error.message };
    if (!claimed) return { error: "This carousel already has a Reel" };
    const { error: jobErr } = await ctx.supabase
      .from("jobs")
      .insert({ owner_id: ctx.user.id, type: "make_reel", payload: { brief_id: briefId, requested: true }, max_attempts: 3, dedupe_key: `reel:${briefId}` });
    if (jobErr && !jobErr.message.includes("duplicate key")) {
      await ctx.supabase.from("briefs").update({ reel_status: brief.reel_status }).eq("id", briefId);
      return { error: jobErr.message };
    }
    await ctx.supabase.from("audit_log").insert({ action: "reel_requested", entity: "brief", entity_id: briefId });
    refresh();
    return { ok: "Making the Reel…" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Ask the worker to put another track, new music from Claude, or none under a finished Reel. */
export async function changeReelMusic(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const briefId = z.string().uuid().parse(form.get("brief_id"));
    const compose = form.get("compose") === "1";
    const trackId = compose ? null : z.union([z.literal(""), z.string().uuid()]).parse(form.get("track_id")) || null;
    if (trackId) {
      const { data: track } = await ctx.supabase.from("music_tracks").select("id").eq("id", trackId).eq("brand_id", ctx.brand.id).maybeSingle();
      if (!track) return { error: "That track is no longer in the brand kit" };
    }
    const { data: posts } = await ctx.supabase
      .from("variants")
      .select("kind, status, remote_container_id")
      .eq("brief_id", briefId)
      .returns<Pick<Variant, "kind" | "status" | "remote_container_id">[]>();
    if (!posts?.some(canChangeMusic)) return { error: "Every post with this Reel is already approved" };
    const { data: claimed, error } = await ctx.supabase
      .from("briefs")
      .update({ reel_music_changing: true, reel_music_error: null })
      .eq("id", briefId)
      .eq("brand_id", ctx.brand.id)
      .eq("reel_status", "ready")
      .eq("reel_music_changing", false)
      .is("videos_deleted_at", null)
      .select("id")
      .maybeSingle();
    if (error) return { error: error.message };
    if (!claimed) return { error: "The Reel is being worked on, or its video was deleted. Reload the page" };
    const { error: jobErr } = await ctx.supabase
      .from("jobs")
      .insert({ owner_id: ctx.user.id, type: "change_reel_music", payload: { brief_id: briefId, track_id: trackId, compose }, max_attempts: 3, dedupe_key: `reel-music:${briefId}` });
    if (jobErr) {
      await ctx.supabase.from("briefs").update({ reel_music_changing: false }).eq("id", briefId);
      return { error: jobErr.message };
    }
    refresh();
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * "None of these": reject every candidate of a playbook run that still waits for review.
 * For a pain point, that clears the way for a fresh set on the next run.
 */
export async function rejectCandidateSet(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    const briefId = z.string().uuid().parse(form.get("brief_id"));
    const { data: brief } = await ctx.supabase.from("briefs").select("id, candidate_group, pain_point_id").eq("id", briefId).maybeSingle();
    if (!brief?.candidate_group) return { error: "This brief isn't a playbook candidate" };
    const { data: set } = await ctx.supabase.from("briefs").select("id").eq("candidate_group", brief.candidate_group);
    const ids = (set ?? []).map((b) => b.id as string);
    const { data: rejected, error } = await ctx.supabase
      .from("variants")
      .update({ status: "rejected" })
      .in("brief_id", ids)
      .eq("status", "pending_review")
      .select("id");
    if (error) return { error: error.message };
    await ctx.supabase.from("audit_log").insert({
      action: "candidate_set_rejected",
      entity: "brief",
      entity_id: briefId,
      data: { candidate_group: brief.candidate_group, briefs: ids, variants: rejected?.length ?? 0 },
    });
    refresh();
    return {
      ok: brief.pain_point_id
        ? "Rejected. The next run writes a fresh set for this pain point."
        : `Rejected ${ids.length} candidate${ids.length === 1 ? "" : "s"}.`,
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
