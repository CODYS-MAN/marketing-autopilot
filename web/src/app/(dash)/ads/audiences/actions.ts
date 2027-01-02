"use server";
import type { AdsConnection, AudienceIdeasRow, TopAdsRow } from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { enqueueAds, enqueueTopAds } from "@/lib/ads";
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
const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

export async function suggestAudiences(): Promise<ActionResult> {
  return run(async (ctx) => {
    if (!ctx.brand.product_facts.trim()) throw new Error("Describe your product in the brand kit first.");
    const now = await ctx.supabase.from("ads_audience_ideas").select("running").eq("brand_id", ctx.brand.id).maybeSingle<Pick<AudienceIdeasRow, "running">>();
    fail(now.error);
    if (now.data?.running) return "Already working on it.";
    const mark = (running: boolean) => ctx.supabase.from("ads_audience_ideas").upsert({ brand_id: ctx.brand.id, running }, { onConflict: "brand_id" });
    // The worker clears the mark, so it has to be there before the job is.
    fail((await mark(true)).error);
    try {
      // The last run has saved its list, but its job isn't closed yet: nobody would clear the mark.
      if (!(await enqueueAds(ctx, "ads_suggest_audiences"))) throw new Error("The last run is just finishing. Try again in a moment.");
    } catch (e) {
      await mark(false);
      throw e;
    }
    await ctx.supabase.from("audit_log").insert({ action: "ads_audiences_suggested", entity: "brand", entity_id: ctx.brand.id });
    return "Started";
  });
}

/** Reads the ads of every competitor that has a Facebook Page again. */
export async function readAdsAgain(): Promise<ActionResult> {
  return run(async (ctx) => {
    const { data, error } = await ctx.supabase
      .from("ads_competitors")
      .select("id, ads_competitor_identities!inner(kind, status)")
      .eq("brand_id", ctx.brand.id)
      .eq("status", "confirmed")
      .eq("ads_competitor_identities.kind", "facebook_page")
      .eq("ads_competitor_identities.status", "confirmed")
      .returns<{ id: string }[]>();
    fail(error);
    if (!data?.length) throw new Error("None of your competitors has a Facebook Page yet. Set it on the Competitors tab.");
    await Promise.all(data.map((c) => enqueueAds(ctx, "ads_sync_library", c.id)));
    return "Started";
  });
}

/** Searches Meta's library for ads worth learning from, for one suggested audience. */
export async function findTopAds(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const { n, name, kind } = z.object({ n: z.coerce.number().int().min(1).max(100), name: z.string().max(200), kind: z.enum(["any", "ai"]) }).parse(Object.fromEntries(form));
    const [ideas, connection, now] = await Promise.all([
      ctx.supabase.from("ads_audience_ideas").select("running, result").eq("brand_id", ctx.brand.id).maybeSingle<Pick<AudienceIdeasRow, "running" | "result">>(),
      ctx.supabase.from("ads_connections").select("status").eq("brand_id", ctx.brand.id).eq("kind", "meta_ad_library").maybeSingle<Pick<AdsConnection, "status">>(),
      ctx.supabase.from("ads_top_ads").select("running").eq("brand_id", ctx.brand.id).eq("audience", n).eq("kind", kind).maybeSingle<Pick<TopAdsRow, "running">>(),
    ]);
    fail(ideas.error ?? connection.error ?? now.error);
    if (ideas.data?.running) throw new Error("New audiences are being suggested. Wait for them first.");
    if (!ideas.data?.result?.audiences.some((a) => a.n === n && a.name === name)) throw new Error("This suggestion no longer exists. Reload the page.");
    if (connection.data?.status !== "connected") throw new Error("Connect Meta on the Competitors tab first.");
    if (now.data?.running) return "Already searching.";
    const mark = (running: boolean) => ctx.supabase.from("ads_top_ads").upsert({ brand_id: ctx.brand.id, audience: n, kind, running }, { onConflict: "brand_id,audience,kind" });
    // The worker clears the mark, so it has to be there before the job is.
    fail((await mark(true)).error);
    try {
      if (!(await enqueueTopAds(ctx, n, kind))) throw new Error("The last search is just finishing. Try again in a moment.");
    } catch (e) {
      await mark(false);
      throw e;
    }
    await ctx.supabase.from("audit_log").insert({ action: "ads_top_searched", entity: "brand", entity_id: ctx.brand.id, data: { audience: name, kind } });
    return "Started";
  });
}

/** Copies a suggested audience to the Audiences page, where posts take their topics from. */
export async function addToAudiences(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const n = z.coerce.number().int().min(1).max(100).parse(form.get("n"));
    const name = z.string().max(200).parse(form.get("name"));
    const { data, error } = await ctx.supabase.from("ads_audience_ideas").select("result").eq("brand_id", ctx.brand.id).maybeSingle<Pick<AudienceIdeasRow, "result">>();
    fail(error);
    // The name too: a new list may have replaced the one on the screen.
    const idea = data?.result?.audiences.find((a) => a.n === n && a.name === name);
    if (!idea) throw new Error("This suggestion no longer exists. Reload the page.");
    const old = await ctx.supabase.from("audiences").select("id").eq("brand_id", ctx.brand.id).eq("name", idea.name).limit(1);
    fail(old.error);
    if (old.data?.length) return "Already in your audiences.";
    const added = await ctx.supabase.from("audiences").insert({ brand_id: ctx.brand.id, name: idea.name, description: idea.who }).select("id").single<{ id: string }>();
    fail(added.error);
    await ctx.supabase.from("audit_log").insert({ action: "audience_added", entity: "audience", entity_id: added.data!.id, data: { name: idea.name } });
    return "Added";
  });
}
