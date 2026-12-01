"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };

type Ctx = Awaited<ReturnType<typeof requireBrand>>;

const MAX_PAIN_POINTS_PER_ADD = 20;

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ok = await fn(await requireBrand());
    refresh();
    return { ok };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

const Id = z.string().uuid();
const Name = z.string().trim().min(1, "Name the audience").max(120);
const Description = z.string().trim().max(2000);
const PainPoint = z.string().trim().min(1, "Describe the pain point").max(500, "Keep a pain point under 500 characters");

async function audit(ctx: Ctx, action: string, entity: string, id: string, data: Record<string, unknown> = {}) {
  await ctx.supabase.from("audit_log").insert({ action, entity, entity_id: id, data });
}

export async function addAudience(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const name = Name.parse(form.get("name"));
    const description = Description.parse(form.get("description") ?? "");
    const { data, error } = await ctx.supabase
      .from("audiences")
      .insert({ brand_id: ctx.brand.id, name, description })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    await audit(ctx, "audience_added", "audience", data.id, { name });
    return `Added ${name}. Now add its pain points.`;
  });
}

export async function saveAudience(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const name = Name.parse(form.get("name"));
    const description = Description.parse(form.get("description") ?? "");
    const { error } = await ctx.supabase.from("audiences").update({ name, description }).eq("id", id).eq("brand_id", ctx.brand.id);
    if (error) throw new Error(error.message);
    return "Saved";
  });
}

export async function setAudienceActive(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const id = Id.parse(form.get("id"));
  const active = form.get("active") === "true";
  await ctx.supabase.from("audiences").update({ active }).eq("id", id).eq("brand_id", ctx.brand.id);
  refresh();
}

export async function deleteAudience(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const id = Id.parse(form.get("id"));
  const { data } = await ctx.supabase.from("audiences").delete().eq("id", id).eq("brand_id", ctx.brand.id).select("name");
  await audit(ctx, "audience_deleted", "audience", id, { name: (data?.[0] as { name?: string } | undefined)?.name });
  refresh();
}

/** Add one pain point per non-empty line. */
export async function addPainPoints(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const audienceId = Id.parse(form.get("audience_id"));
    const lines = String(form.get("pain_points") ?? "")
      .split("\n")
      .map((l) => l.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, "").trim())
      .filter(Boolean);
    if (lines.length === 0) throw new Error("Write at least one pain point");
    if (lines.length > MAX_PAIN_POINTS_PER_ADD) throw new Error(`Add at most ${MAX_PAIN_POINTS_PER_ADD} at a time`);
    const descriptions = lines.map((l) => PainPoint.parse(l));
    const { data: audience } = await ctx.supabase.from("audiences").select("id").eq("id", audienceId).eq("brand_id", ctx.brand.id).maybeSingle();
    if (!audience) throw new Error("Audience not found");
    const { error } = await ctx.supabase
      .from("pain_points")
      .insert(descriptions.map((description) => ({ brand_id: ctx.brand.id, audience_id: audienceId, description })));
    if (error) throw new Error(error.message);
    await audit(ctx, "pain_points_added", "audience", audienceId, { count: descriptions.length });
    return `Added ${descriptions.length} pain point${descriptions.length === 1 ? "" : "s"}`;
  });
}

export async function savePainPoint(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const description = PainPoint.parse(form.get("description"));
    const { error } = await ctx.supabase.from("pain_points").update({ description }).eq("id", id).eq("brand_id", ctx.brand.id);
    if (error) throw new Error(error.message);
    return "Saved";
  });
}

export async function setPainPointActive(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const id = Id.parse(form.get("id"));
  const active = form.get("active") === "true";
  await ctx.supabase.from("pain_points").update({ active }).eq("id", id).eq("brand_id", ctx.brand.id);
  refresh();
}

export async function deletePainPoint(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const id = Id.parse(form.get("id"));
  await ctx.supabase.from("pain_points").delete().eq("id", id).eq("brand_id", ctx.brand.id);
  await audit(ctx, "pain_point_deleted", "pain_point", id);
  refresh();
}
