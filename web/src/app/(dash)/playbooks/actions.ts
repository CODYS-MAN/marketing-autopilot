"use server";
import { randomUUID } from "node:crypto";
import { coveredPainPoints, hasVisualKit, isValidTimeZone, noPainPointsReason, type Playbook, playbookDueDate, REEL_MOODS, type TopicChoice } from "@ma/core";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";
import { flattenPainPoints, loadAudiences, loadVisualKit, scheduleLabel } from "@/lib/playbooks";

export type ActionResult = { ok?: string; error?: string };

type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function loadPlaybook(ctx: Ctx, id: string): Promise<Playbook> {
  const { data } = await ctx.supabase.from("playbooks").select("*").eq("id", id).maybeSingle<Playbook>();
  if (!data) throw new Error("Playbook not found");
  return data;
}

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ok = await fn(await requireBrand());
    refresh();
    return { ok };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

export async function createPlaybook(form: FormData): Promise<void> {
  const { supabase, user, brand } = await requireBrand();
  const name = z.string().trim().min(1, "Name it").max(120).parse(form.get("name"));
  const { data: accounts } = await supabase.from("accounts").select("id, timezone").eq("status", "connected");
  const { data, error } = await supabase
    .from("playbooks")
    .insert({
      owner_id: user.id,
      brand_id: brand.id,
      name,
      target_account_ids: (accounts ?? []).map((a) => a.id),
      timezone: accounts?.[0]?.timezone ?? "UTC",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  redirect(`/playbooks/${data.id}`);
}

const Settings = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1, "Name it").max(120),
  prompt: z.string().max(20000),
  topic_source: z.enum(["brief", "audiences"]),
  accounts: z.array(z.string().uuid()),
  candidates_per_run: z.coerce.number().int().min(1).max(4),
  make_reels: z.boolean(),
  reel_mood: z.enum(REEL_MOODS),
  run_days: z.array(z.coerce.number().int().min(0).max(6)).min(1, "Pick at least one day"),
  run_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:MM"),
  timezone: z.string().refine(isValidTimeZone, "Unknown timezone"),
});

/** The audience and pain point picked in the form ("" = all of them), checked against the workspace. */
async function parseTopicChoice(ctx: Ctx, form: FormData): Promise<TopicChoice> {
  const audienceId = z.string().parse(form.get("audience_id") ?? "");
  const painPointId = z.string().parse(form.get("pain_point_id") ?? "");
  if (!audienceId) return { topic_scope: "all", audience_id: null, pain_point_id: null };
  const audience = (await loadAudiences(ctx.supabase, ctx.brand.id)).find((a) => a.id === audienceId);
  if (!audience) throw new Error("Pick an audience");
  if (!painPointId) return { topic_scope: "audience", audience_id: audience.id, pain_point_id: null };
  const point = audience.pain_points.find((p) => p.id === painPointId);
  if (!point) throw new Error("Pick a pain point");
  return { topic_scope: "pain_point", audience_id: audience.id, pain_point_id: point.id };
}

export async function savePlaybook(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const s = Settings.parse({
      id: form.get("id"),
      name: form.get("name"),
      prompt: form.get("prompt") ?? "",
      topic_source: form.get("topic_source") ?? "brief",
      accounts: form.getAll("accounts"),
      candidates_per_run: form.get("candidates_per_run"),
      make_reels: form.get("make_reels") === "on",
      reel_mood: form.get("reel_mood") ?? "any",
      run_days: form.getAll("run_days"),
      run_time: form.get("run_time"),
      timezone: form.get("timezone"),
    });
    const pb = await loadPlaybook(ctx, s.id);
    if (pb.active && s.accounts.length === 0) throw new Error("Pick at least one account, or pause the playbook first");
    const { data: owned } = await ctx.supabase.from("accounts").select("id").in("id", s.accounts);
    if ((owned ?? []).length !== s.accounts.length) throw new Error("Unknown account selected");
    // With topics from the brief the choice isn't shown, so an earlier one is kept for later.
    const choice = s.topic_source === "audiences" ? await parseTopicChoice(ctx, form) : {};
    const { error } = await ctx.supabase
      .from("playbooks")
      .update({
        name: s.name,
        prompt: s.prompt,
        topic_source: s.topic_source,
        ...choice,
        target_account_ids: s.accounts,
        candidates_per_run: s.candidates_per_run,
        make_reels: s.make_reels,
        reel_mood: s.reel_mood,
        run_days: s.run_days,
        run_time: s.run_time,
        timezone: s.timezone,
      })
      .eq("id", s.id);
    if (error) throw new Error(error.message);
    return "Saved";
  });
}

/** Stop the scheduled runs, or start them again. Settings, template and finished posts stay as they are. */
export async function setPlaybookActive(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const pb = await loadPlaybook(ctx, z.string().uuid().parse(form.get("id")));
    const active = z.enum(["true", "false"]).parse(form.get("active")) === "true";
    if (active && pb.template_status !== "approved") throw new Error("Approve a template first (step 3)");
    if (active && pb.target_account_ids.length === 0) throw new Error("Pick at least one account first (step 2)");
    const { error } = await ctx.supabase.from("playbooks").update({ active }).eq("id", pb.id);
    if (error) throw new Error(error.message);
    await ctx.supabase.from("audit_log").insert({ action: active ? "playbook_resumed" : "playbook_paused", entity: "playbook", entity_id: pb.id });
    if (!active) return "Paused. No new content until you resume.";
    return playbookDueDate({ ...pb, active }, new Date())
      ? "Running. Today's run starts within 15 minutes."
      : `Running ${scheduleLabel(pb)}.`;
  });
}

const ReferenceMedia = z.array(
  z.object({ path: z.string().min(1), mime: z.enum(["image/jpeg", "image/png", "image/webp"]) }),
).max(10, "At most 10 reference slides");

/** Replace the reference slides (already uploaded by the browser into the playbook's folder). */
export async function setReferences(id: string, media: z.input<typeof ReferenceMedia>): Promise<ActionResult> {
  return run(async (ctx) => {
    const list = ReferenceMedia.parse(media);
    const pb = await loadPlaybook(ctx, z.string().uuid().parse(id));
    const prefix = `${ctx.user.id}/playbooks/${pb.id}/ref/`;
    if (!list.every((m) => m.path.startsWith(prefix))) throw new Error("Invalid reference path");
    const { error } = await ctx.supabase
      .from("playbooks")
      // Uploading slides means copying them.
      .update({ reference_media: list, ...(list.length ? { look_source: "reference" } : {}) })
      .eq("id", pb.id);
    if (error) throw new Error(error.message);
    const keep = new Set(list.map((m) => m.path));
    const stale = pb.reference_media.map((m) => m.path).filter((p) => !keep.has(p));
    if (stale.length) await ctx.supabase.storage.from("media").remove(stale);
    return list.length ? `Saved ${list.length} reference slide${list.length === 1 ? "" : "s"}` : "Reference cleared";
  });
}

const Look = z.object({
  id: z.string().uuid(),
  look_source: z.enum(["reference", "brand_kit"]),
  design_prompt: z.string().trim().max(4000, "Keep the design prompt under 4,000 characters").optional(),
});

/** Where the template's look comes from: the uploaded reference, or the brand kit and a design prompt. */
export async function saveLook(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const s = Look.parse({ id: form.get("id"), look_source: form.get("look_source"), design_prompt: form.get("design_prompt") ?? undefined });
    const pb = await loadPlaybook(ctx, s.id);
    if (s.look_source === "reference" && pb.reference_media.length === 0) throw new Error("Upload the reference slides first");
    const { error } = await ctx.supabase
      .from("playbooks")
      .update({ look_source: s.look_source, ...(s.design_prompt === undefined ? {} : { design_prompt: s.design_prompt }) })
      .eq("id", pb.id);
    if (error) throw new Error(error.message);
    return `Saved. ${pb.template ? "Rebuild" : "Build"} the template in step 3 to use it.`;
  });
}

export async function requestTemplateBuild(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const pb = await loadPlaybook(ctx, z.string().uuid().parse(form.get("id")));
    const note = z.string().trim().max(2000).parse(form.get("note") ?? "");
    // The button builds what step 1 shows, whether or not that was saved.
    const s = Look.parse({ id: pb.id, look_source: form.get("look_source") ?? pb.look_source, design_prompt: form.get("design_prompt") ?? undefined });
    if (s.look_source === "reference" && pb.reference_media.length === 0) throw new Error("Upload the reference carousel first");
    if (s.look_source === "brand_kit" && !hasVisualKit(await loadVisualKit(ctx.supabase, ctx.brand))) {
      throw new Error("The brand kit is empty. Add colors, a font or a logo on the Brand kit page first");
    }
    if (pb.template_status === "building") throw new Error("A template is already being built");
    const { error } = await ctx.supabase
      .from("playbooks")
      .update({
        look_source: s.look_source,
        ...(s.design_prompt === undefined ? {} : { design_prompt: s.design_prompt }),
        template_status: "building",
        template_note: note || null,
      })
      .eq("id", pb.id);
    if (error) throw new Error(error.message);
    const { error: jobErr } = await ctx.supabase.from("jobs").insert({
      owner_id: ctx.user.id,
      type: "build_template",
      payload: { playbook_id: pb.id },
      max_attempts: 2,
      dedupe_key: `template:${pb.id}`,
    });
    if (jobErr) throw new Error(jobErr.message);
    await ctx.supabase.from("audit_log").insert({ action: "template_build_requested", entity: "playbook", entity_id: pb.id, data: { note } });
    return "Building the template. This takes a few minutes.";
  });
}

export async function approveTemplate(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const pb = await loadPlaybook(ctx, z.string().uuid().parse(form.get("id")));
    if (pb.template_status !== "ready") throw new Error("There is no new template to approve");
    const { error } = await ctx.supabase.from("playbooks").update({ template_status: "approved" }).eq("id", pb.id);
    if (error) throw new Error(error.message);
    await ctx.supabase.from("audit_log").insert({ action: "template_approved", entity: "playbook", entity_id: pb.id });
    return "Template approved";
  });
}

export async function generateNow(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const pb = await loadPlaybook(ctx, z.string().uuid().parse(form.get("id")));
    if (pb.template_status !== "approved") throw new Error("Approve the template first");
    if (pb.target_account_ids.length === 0) throw new Error("Pick at least one account first");
    const points = pb.topic_source === "audiences" ? coveredPainPoints(pb, flattenPainPoints(await loadAudiences(ctx.supabase, ctx.brand.id))) : null;
    if (points?.length === 0) throw new Error(noPainPointsReason(pb));
    const runKey = randomUUID();
    const { error } = await ctx.supabase.from("jobs").insert({
      owner_id: ctx.user.id,
      type: "generate_playbook_posts",
      payload: { playbook_id: pb.id, run_key: runKey },
      max_attempts: 3,
      dedupe_key: `playbook:${pb.id}:manual:${runKey}`,
    });
    if (error) throw new Error(error.message);
    await ctx.supabase.from("audit_log").insert({ action: "playbook_run_requested", entity: "playbook", entity_id: pb.id });
    const n = `${pb.candidates_per_run} candidate${pb.candidates_per_run === 1 ? "" : "s"}`;
    if (!points) return `Writing ${n}. They appear in the review queue in a few minutes.`;
    return points.length === 1
      ? `Writing ${n} for “${points[0]!.description}”, unless earlier ones still wait for your pick. They appear in the review queue in a few minutes.`
      : `Writing ${n} for each of ${points.length} pain points, except those with candidates still waiting for your pick. They appear in the review queue over the next minutes.`;
  });
}

export async function deletePlaybook(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const pb = await loadPlaybook(ctx, z.string().uuid().parse(form.get("id")));
  const files = [...pb.reference_media, ...pb.template_sample].map((m) => m.path);
  if (files.length) await ctx.supabase.storage.from("media").remove(files);
  const { error } = await ctx.supabase.from("playbooks").delete().eq("id", pb.id);
  if (error) throw new Error(error.message);
  await ctx.supabase.from("audit_log").insert({ action: "playbook_deleted", entity: "playbook", entity_id: pb.id, data: { name: pb.name } });
  redirect("/playbooks");
}
