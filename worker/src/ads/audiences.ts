import {
  AudienceIdeasSchema, audiencesIssues, audiencesRequest, audiencesSystem, type Brand, checkedAudiences, competitorAudiences, type CompetitorReachRow, type CompetitorTargetingRow, groupMessages, type OurAudience,
} from "@ma/core";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import { log } from "../log";
import { askTwice, countRun, loadAds, type PlanDeps } from "./plans";

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

const PAINS = 6;

/** Reads whom competitors' ads speak to and reached, and suggests audiences for ours. No web search: the ads say enough. */
export async function handleAdsSuggestAudiences(deps: PlanDeps, job: { brand_id: string }): Promise<void> {
  const { db } = deps;
  const brand = must(await db.from("brands").select("*").eq("id", job.brand_id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  if (!brand.product_facts.trim()) throw new PermanentJobError("Describe your product in the brand kit first.");
  const [competitors, targeting, reach, audiences, ads] = await Promise.all([
    db.from("ads_competitors").select("id, name").eq("brand_id", brand.id).eq("status", "confirmed").order("created_at").returns<{ id: string; name: string }[]>().then((r) => must(r, "ads_competitors") ?? []),
    db.from("ads_competitor_targeting").select("*").eq("brand_id", brand.id).returns<CompetitorTargetingRow[]>().then((r) => must(r, "ads_competitor_targeting") ?? []),
    db.from("ads_competitor_reach").select("*").eq("brand_id", brand.id).returns<CompetitorReachRow[]>().then((r) => must(r, "ads_competitor_reach") ?? []),
    db.from("audiences").select("name, description, pain_points(description, active)").eq("brand_id", brand.id).eq("active", true).order("created_at").returns<{ name: string; description: string; pain_points: { description: string; active: boolean }[] }[]>().then((r) => must(r, "audiences") ?? []),
    loadAds(db, brand.id),
  ]);
  const { messages } = groupMessages(ads, competitors);
  if (messages.length === 0) throw new PermanentJobError("There are no competitors' ads to read yet.");
  await countRun(deps, brand.id, "audiences");

  // Those without ads would only invite guesses.
  const advertising = competitors.filter((c) => ads.some((a) => a.competitor_id === c.id));
  const ours: OurAudience[] = audiences.map((a) => ({ name: a.name, description: a.description, pains: a.pain_points.filter((p) => p.active).slice(0, PAINS).map((p) => p.description) }));
  const context = { brand, messages, competitors: competitorAudiences(advertising, targeting, reach), ours };
  const answer = await askTwice(
    deps,
    { model: deps.model, system: audiencesSystem(brand), messages: [{ role: "user", content: audiencesRequest(context) }], schema: AudienceIdeasSchema, effort: "medium", maxTokens: 16_000 },
    (a) => audiencesIssues(a, context),
  );
  const result = checkedAudiences(answer, context);
  if (result.audiences.length === 0) throw new Error("Claude suggested no audience. Try again.");
  must(
    await db.from("ads_audience_ideas").upsert({ brand_id: brand.id, running: false, result, last_error: null, written_at: (deps.now?.() ?? new Date()).toISOString() }, { onConflict: "brand_id" }).select("brand_id"),
    "ads_audience_ideas",
  );
  log.info("audiences suggested", { brand: brand.id, audiences: result.audiences.length, messages: messages.length });
}

/** Called when the job has exhausted its retries. The last list stays. */
export async function markAudiencesJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "ads_suggest_audiences" || typeof payload.brand_id !== "string") return;
  await db.from("ads_audience_ideas").update({ running: false, last_error: message.slice(0, 1000) }).eq("brand_id", payload.brand_id);
}
