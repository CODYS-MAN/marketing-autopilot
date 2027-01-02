import {
  type AdsConnection, type AppUsers, AudienceIdeasSchema, type AudienceIdeas, audiencesIssues, audiencesRequest, audiencesSystem, type AudienceTerms, type Brand, checkedAudiences, checkedInterests, checkedUsers,
  competitorAudiences, type CompetitorReachRow, type CompetitorTargetingRow, groupMessages, type Interest, InterestsSchema, interestsRequest, interestsSystem, interestTerms, narrowEnough, type OurAudience, pickUserReviews, type ResearchApp,
  shortName, termsOf, usersRequest, UsersSchema, usersSystem,
} from "@ma/core";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import { log } from "../log";
import { findApps, MAX_APPS, readReviews, type StoreCompetitor } from "../research/handlers";
import { type MetaAdsApi, MetaAdsError } from "./meta-ads";
import { askTwice, countRun, loadAds, type PlanDeps } from "./plans";

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

const PAINS = 6;
const SEARCHES_AT_ONCE = 4;

/**
 * Reads who uses similar apps (their reviews) and whom competitors' ads speak to and reached, suggests
 * audiences for ours, and finds interests for them in Meta's list. Reviews and interests are extras: without
 * them the list is still worth having.
 */
export async function handleAdsSuggestAudiences(deps: PlanDeps, job: { brand_id: string }): Promise<void> {
  const { db } = deps;
  const brand = must(await db.from("brands").select("*").eq("id", job.brand_id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  if (!brand.product_facts.trim()) throw new PermanentJobError("Describe your product in the brand kit first.");
  const [competitors, targeting, reach, audiences, ads] = await Promise.all([
    db.from("ads_competitors").select("id, name, ads_competitor_identities(kind, external_id, status)").eq("brand_id", brand.id).eq("status", "confirmed").order("created_at").returns<StoreCompetitor[]>().then((r) => must(r, "ads_competitors") ?? []),
    db.from("ads_competitor_targeting").select("*").eq("brand_id", brand.id).returns<CompetitorTargetingRow[]>().then((r) => must(r, "ads_competitor_targeting") ?? []),
    db.from("ads_competitor_reach").select("*").eq("brand_id", brand.id).returns<CompetitorReachRow[]>().then((r) => must(r, "ads_competitor_reach") ?? []),
    db.from("audiences").select("name, description, pain_points(description, active)").eq("brand_id", brand.id).eq("active", true).order("created_at").returns<{ name: string; description: string; pain_points: { description: string; active: boolean }[] }[]>().then((r) => must(r, "audiences") ?? []),
    loadAds(db, brand.id),
  ]);
  const { messages } = groupMessages(ads, competitors);
  if (messages.length === 0) throw new PermanentJobError("There are no competitors' ads to read yet.");
  await countRun(deps, brand.id, "audiences");
  const users = await readUsers(deps, brand, competitors);

  // Those without ads would only invite guesses.
  const advertising = competitors.filter((c) => ads.some((a) => a.competitor_id === c.id));
  const ours: OurAudience[] = audiences.map((a) => ({ name: a.name, description: a.description, pains: a.pain_points.filter((p) => p.active).slice(0, PAINS).map((p) => p.description) }));
  const context = { brand, messages, competitors: competitorAudiences(advertising, targeting, reach), ours, users };
  const answer = await askTwice(
    deps,
    { model: deps.model, system: audiencesSystem(brand), messages: [{ role: "user", content: audiencesRequest(context) }], schema: AudienceIdeasSchema, effort: "medium", maxTokens: 16_000 },
    (a) => audiencesIssues(a, context),
  );
  const list = checkedAudiences(answer, context);
  if (list.audiences.length === 0) throw new Error("Claude suggested no audience. Try again.");
  const result = await withInterests(deps, brand.id, list, termsOf(answer, list.audiences));
  // Their numbers start again, so what was found for the old ones would stand under the wrong people.
  must(await db.from("ads_top_ads").delete().eq("brand_id", brand.id).select("audience"), "ads_top_ads");
  must(
    await db.from("ads_audience_ideas").upsert({ brand_id: brand.id, running: false, result, last_error: null, written_at: (deps.now?.() ?? new Date()).toISOString() }, { onConflict: "brand_id" }).select("brand_id"),
    "ads_audience_ideas",
  );
  log.info("audiences suggested", { brand: brand.id, audiences: result.audiences.length, messages: messages.length, traits: users.reduce((n, u) => n + u.traits.length, 0), interests: result.audiences.reduce((n, a) => n + (a.interests?.length ?? 0), 0) });
}

/** What reviewers of similar apps say about themselves. Empty if the App Store or Claude doesn't answer. */
async function readUsers(deps: PlanDeps, brand: Brand, competitors: StoreCompetitor[]): Promise<AppUsers[]> {
  try {
    await findApps(deps, brand, competitors);
    const apps = must(await deps.db.from("research_apps").select("*").eq("brand_id", brand.id).eq("status", "active").order("created_at").limit(MAX_APPS).returns<ResearchApp[]>(), "research_apps") ?? [];
    if (apps.length === 0) return [];
    const read = (await readReviews(deps, apps)).map((r) => ({ ...r, competitor_id: apps.find((a) => a.app_id === r.app_id)?.competitor_id ?? null }));
    const named = read.map((r) => ({ competitor_id: r.competitor_id, name: shortName(competitors.find((c) => c.id === r.competitor_id)?.name ?? r.name), reviews: r.reviews }));
    const reviews = pickUserReviews(named, deps.now?.() ?? new Date());
    if (reviews.length === 0) return [];
    const answer = await deps.claude()({ model: deps.model, system: usersSystem(brand), messages: [{ role: "user", content: usersRequest(named, reviews) }], schema: UsersSchema, effort: "medium", maxTokens: 16_000 });
    return checkedUsers(answer, named, reviews);
  } catch (e) {
    log.warn("users of similar apps not read", { brand: brand.id, error: (e as Error).message });
    return [];
  }
}

/** Interests that exist in Meta's list. Whatever goes wrong here is told next to the list, never instead of it. */
async function withInterests(deps: PlanDeps, brandId: string, list: AudienceIdeas, audiences: AudienceTerms[]): Promise<AudienceIdeas> {
  const without = (interests_note: string): AudienceIdeas => ({ ...list, interests_note });
  try {
    const api = await openInterests(deps, brandId);
    if (!api) return without("Connect Meta on the Competitors tab to get interests as well.");
    const found = narrowEnough(await searchAll(api, interestTerms(audiences)));
    if (found.length === 0) return without("Meta's list has nothing that fits these people.");
    const answer = await deps.claude()({ model: deps.model, system: interestsSystem, messages: [{ role: "user", content: interestsRequest(audiences, found) }], schema: InterestsSchema, effort: "low", maxTokens: 4000 });
    return { ...list, interests_note: null, audiences: list.audiences.map((a) => ({ ...a, interests: checkedInterests(answer, a.n, found) })) };
  } catch (e) {
    log.warn("interests not found", { brand: brandId, error: (e as Error).message });
    return without(e instanceof MetaAdsError ? `Meta didn't give us its interests: ${e.message}` : "The interests couldn't be looked up this time. Suggest again to retry.");
  }
}

/** Either Meta login can search the interests; the one for the ad library is there first. */
async function openInterests(deps: PlanDeps, brandId: string): Promise<Pick<MetaAdsApi, "interests"> | null> {
  const now = deps.now?.() ?? new Date();
  const rows = must(
    await deps.db.from("ads_connections").select("id, expires_at").eq("brand_id", brandId).eq("status", "connected").in("kind", ["meta_ad_library", "meta_ads"]).order("kind").returns<Pick<AdsConnection, "id" | "expires_at">[]>(),
    "ads_connections",
  ) ?? [];
  for (const c of rows) {
    if (c.expires_at && new Date(c.expires_at) <= now) continue;
    const token = must(await deps.db.rpc("get_ads_token", { p_connection_id: c.id }), "get_ads_token") as string | null;
    if (token) return deps.meta(token);
  }
  return null;
}

/** A few searches at a time. One that fails is skipped, unless none works. */
async function searchAll(api: Pick<MetaAdsApi, "interests">, terms: string[]): Promise<Interest[]> {
  const found = new Map<string, Interest>();
  const queue = [...terms];
  let failure: Error | null = null;
  await Promise.all(Array.from({ length: SEARCHES_AT_ONCE }, async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
      try {
        for (const i of await api.interests(t)) found.set(i.id, i);
      } catch (e) {
        failure = e as Error;
        // Asking on would only make a limit last longer.
        if (e instanceof MetaAdsError && e.reason !== "temporary") queue.length = 0;
      }
    }
  }));
  if (found.size === 0 && failure) throw failure;
  return [...found.values()];
}

/** Called when the job has exhausted its retries. The last list stays. */
export async function markAudiencesJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "ads_suggest_audiences" || typeof payload.brand_id !== "string") return;
  await db.from("ads_audience_ideas").update({ running: false, last_error: message.slice(0, 1000) }).eq("brand_id", payload.brand_id);
}
