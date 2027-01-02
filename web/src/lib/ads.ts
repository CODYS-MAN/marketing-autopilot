import "server-only";
import type { AdsCompetitor, TopKind } from "@ma/core";
import type { requireBrand } from "./auth";

type Ctx = Awaited<ReturnType<typeof requireBrand>>;
type AdsJob = "ads_find_competitors" | "ads_look_up_competitor" | "ads_sync_library" | "ads_summarize" | "ads_suggest_audiences";
const KEYS: Record<AdsJob, string> = { ads_find_competitors: "ads-find", ads_look_up_competitor: "ads-lookup", ads_sync_library: "ads-sync", ads_summarize: "ads-summary", ads_suggest_audiences: "ads-audiences" };

/** Queues ads work. False if the same work is already queued or running. */
export async function enqueueAds(ctx: Ctx, type: AdsJob, competitorId?: string, extra: Record<string, unknown> = {}): Promise<boolean> {
  const key = extra.page_only ? "ads-page" : KEYS[type];
  const { error } = await ctx.supabase.from("jobs").insert({
    type,
    payload: { brand_id: ctx.brand.id, ...(competitorId ? { competitor_id: competitorId } : {}), ...extra },
    dedupe_key: `${key}:${competitorId ?? ctx.brand.id}`,
    max_attempts: 3,
  });
  if (error && !error.message.includes("duplicate key")) throw new Error(error.message);
  return !error;
}

/** One search per audience and kind at a time. False if it's already queued or running. */
export async function enqueueTopAds(ctx: Ctx, audience: number, kind: TopKind): Promise<boolean> {
  const { error } = await ctx.supabase.from("jobs").insert({ type: "ads_find_top_ads", payload: { brand_id: ctx.brand.id, audience, kind }, dedupe_key: `ads-top:${ctx.brand.id}:${audience}:${kind}`, max_attempts: 3 });
  if (error && !error.message.includes("duplicate key")) throw new Error(error.message);
  return !error;
}

export type PlanJob = "ads_plan_analysis" | "ads_plan_scripts" | "ads_plan_ideas";

/** Queues Claude work for a plan. False if the same work is still in the queue. */
export async function enqueuePlan(ctx: Ctx, type: PlanJob, planId: string, extra: { like?: number; fresh?: boolean } = {}): Promise<boolean> {
  const { error } = await ctx.supabase.from("jobs").insert({ type, payload: { brand_id: ctx.brand.id, plan_id: planId, ...extra }, dedupe_key: `${type}:${planId}`, max_attempts: 3 });
  if (error && !error.message.includes("duplicate key")) throw new Error(error.message);
  return !error;
}

export async function isOwner(ctx: Ctx): Promise<boolean> {
  const { data } = await ctx.supabase.rpc("is_brand_owner", { p_brand: ctx.brand.id });
  return data === true;
}

/** After connecting Meta: find the missing Pages and read the ads of the others. */
export async function catchUpAds(ctx: Ctx): Promise<void> {
  const { data } = await ctx.supabase
    .from("ads_competitors")
    .select("id, lookup, ads_competitor_identities(kind, status)")
    .eq("brand_id", ctx.brand.id)
    .eq("status", "confirmed")
    .returns<(Pick<AdsCompetitor, "id" | "lookup"> & { ads_competitor_identities: { kind: string; status: string }[] })[]>();
  for (const c of data ?? []) {
    const page = c.ads_competitor_identities.some((i) => i.kind === "facebook_page" && i.status === "confirmed");
    if (page) await enqueueAds(ctx, "ads_sync_library", c.id);
    // One that's still being looked up finds its Page itself.
    else if (c.lookup === "done") await enqueueAds(ctx, "ads_look_up_competitor", c.id, { page_only: true });
  }
}
