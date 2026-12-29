"use server";
import { AppStore, parseAppStoreLink } from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };
type Ctx = Awaited<ReturnType<typeof requireBrand>>;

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
const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

export async function startResearch(): Promise<ActionResult> {
  return run(async (ctx) => {
    if (!ctx.brand.product_facts.trim()) throw new Error("Describe your product in the brand kit first.");
    const running = async (value: boolean) => (await ctx.supabase.from("research_settings").upsert({ brand_id: ctx.brand.id, running: value }, { onConflict: "brand_id" })).error;
    // Before the job, which switches it off when it's done.
    fail(await running(true));
    const { error } = await ctx.supabase.from("jobs").insert({ type: "research_pain_points", payload: { brand_id: ctx.brand.id }, dedupe_key: `research:${ctx.brand.id}`, max_attempts: 3 });
    // Already queued or running: that one does the work.
    if (error && !error.message.includes("duplicate key")) {
      await running(false);
      throw new Error(error.message);
    }
    return "Started";
  });
}

export async function acceptSuggestion(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const v = z
      .object({ id: Id, audience_id: z.string().uuid("Choose an audience"), pain: z.string().transform((t) => t.replace(/\s+/g, " ").trim()).pipe(z.string().min(1, "Describe the pain point").max(500, "Keep a pain point under 500 characters")) })
      .parse({ id: form.get("id"), audience_id: form.get("audience_id"), pain: form.get("pain") });
    const { data, error } = await ctx.supabase.rpc("accept_research_suggestion", { p_id: v.id, p_audience_id: v.audience_id, p_text: v.pain });
    fail(error);
    if (data) await ctx.supabase.from("audit_log").insert({ action: "research_suggestion_accepted", entity: "research_suggestion", entity_id: v.id, data: {} });
    return "Added";
  });
}

/** Turns a suggestion down, or brings it back. */
export async function setSuggestionStatus(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const status = z.enum(["new", "rejected"]).parse(form.get("status"));
  // An accepted one already became a pain point.
  fail((await ctx.supabase.from("research_suggestions").update({ status }).eq("id", Id.parse(form.get("id"))).eq("brand_id", ctx.brand.id).neq("status", "accepted")).error);
  refresh();
}

export async function addApp(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const link = parseAppStoreLink(z.string().trim().max(500).parse(form.get("link") ?? ""));
    if (!link) throw new Error("Paste the app's App Store link, e.g. https://apps.apple.com/us/app/quizlet/id546473125");
    const app = await new AppStore().lookUp(link.app_id, link.country);
    if (!app) throw new Error("The App Store doesn't know this app.");
    const old = await ctx.supabase.from("research_apps").select("id, status").eq("brand_id", ctx.brand.id).eq("app_id", app.app_id).maybeSingle<{ id: string; status: string }>();
    fail(old.error);
    if (old.data?.status === "active") return `${app.name} is already in the list.`;
    if (old.data) fail((await ctx.supabase.from("research_apps").update({ status: "active" }).eq("id", old.data.id)).error);
    else fail((await ctx.supabase.from("research_apps").insert({ brand_id: ctx.brand.id, app_id: app.app_id, name: app.name, developer: app.developer, url: app.url })).error);
    return `Added ${app.name}. Its reviews are read in the next search.`;
  });
}

export async function setAppStatus(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const status = z.enum(["active", "removed"]).parse(form.get("status"));
  fail((await ctx.supabase.from("research_apps").update({ status }).eq("id", Id.parse(form.get("id"))).eq("brand_id", ctx.brand.id)).error);
  refresh();
}
