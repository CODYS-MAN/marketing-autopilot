import {
  type AdEvidence,
  type AdPattern,
  type AppStore,
  type Audience,
  type Brand,
  checkedSuggestions,
  matchApp,
  painResearchRequest,
  PainResearchSchema,
  painResearchSystem,
  parseAppStoreLink,
  pickReviews,
  type ResearchApp,
  shortName,
  type StoreReview,
} from "@ma/core";
import type { StructuredStream } from "../claude";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import { log } from "../log";

export interface ResearchDeps {
  db: Db;
  claude: () => StructuredStream;
  model: string;
  store: Pick<AppStore, "search" | "reviews">;
  now?: () => Date;
}

/** More would make a run slow, and each app's share of the reviews small. */
export const MAX_APPS = 15;
const KNOWN_PAINS = 200;

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

export type StoreCompetitor = { id: string; name: string; ads_competitor_identities: { kind: string; external_id: string; status: string }[] };
type Competitor = StoreCompetitor & { ads_competitor_summaries: { angles: AdPattern[] }[] };

export async function handleResearchPainPoints(deps: ResearchDeps, { brand_id }: { brand_id: string }): Promise<void> {
  const { db } = deps;
  const brand = must(await db.from("brands").select("*").eq("id", brand_id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  if (!brand.product_facts.trim()) throw new PermanentJobError("Describe your product in the brand kit first: only pain points it helps with are suggested.");
  const competitors = must(
    await db.from("ads_competitors").select("id, name, ads_competitor_identities(kind, external_id, status), ads_competitor_summaries(angles)").eq("brand_id", brand.id).eq("status", "confirmed").order("created_at").returns<Competitor[]>(),
    "ads_competitors",
  ) ?? [];

  await findApps(deps, brand, competitors);
  const apps = must(await db.from("research_apps").select("*").eq("brand_id", brand.id).eq("status", "active").order("created_at").limit(MAX_APPS).returns<ResearchApp[]>(), "research_apps") ?? [];
  if (apps.length === 0) throw new PermanentJobError("None of your competitors was found in the App Store. Add an app by its App Store link.");

  const read = await readReviews(deps, apps);
  const now = deps.now?.() ?? new Date();
  const reviews = pickReviews(read, now);
  const finish = async (row: { found: number; last_error: string | null }) =>
    must(
      await db
        .from("research_settings")
        .upsert({ brand_id: brand.id, running: false, last_run_at: now.toISOString(), apps_read: read.filter((a) => a.reviews.length > 0).length, reviews_read: reviews.length, ...row }, { onConflict: "brand_id" })
        .select("brand_id"),
      "research_settings",
    );
  if (reviews.length === 0) {
    await finish({ found: 0, last_error: "These apps have no reviews to learn from yet. Add a bigger app that your customers use, by its App Store link." });
    return;
  }

  const audiences = must(await db.from("audiences").select("id, name, description").eq("brand_id", brand.id).order("created_at").returns<Pick<Audience, "id" | "name" | "description">[]>(), "audiences") ?? [];
  const points = must(await db.from("pain_points").select("description").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(KNOWN_PAINS).returns<{ description: string }[]>(), "pain_points") ?? [];
  const earlier = must(await db.from("research_suggestions").select("pain").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(KNOWN_PAINS).returns<{ pain: string }[]>(), "research_suggestions") ?? [];
  const known = [...new Set([...points.map((p) => p.description), ...earlier.map((s) => s.pain)])];
  const ads = competitors.flatMap((c) =>
    c.ads_competitor_summaries.flatMap((s) => s.angles).map((a): AdEvidence => ({ kind: "ad", competitor_id: c.id, competitor: shortName(c.name), point: a.point, ads: a.ad_ids.length })),
  );

  const answer = await deps.claude()({
    model: deps.model,
    system: painResearchSystem(brand),
    messages: [{ role: "user", content: painResearchRequest({ audiences, known, ads, reviews }) }],
    schema: PainResearchSchema,
    effort: "medium",
    maxTokens: 24_000,
  });
  const found = checkedSuggestions(answer, { audiences, known, ads, reviews });
  if (found.length) must(await db.from("research_suggestions").insert(found.map((s) => ({ ...s, brand_id: brand.id }))).select("id"), "save suggestions");
  await finish({ found: found.length, last_error: null });
  log.info("pain points suggested", { brand: brand.id, reviews: reviews.length, proposed: answer.pain_points.length, added: found.length });
}

/** Looks up competitors that have no App Store app yet. One that isn't found is tried again next time. */
export async function findApps(deps: Pick<ResearchDeps, "db" | "store">, brand: Brand, competitors: StoreCompetitor[]) {
  const { db } = deps;
  const known = must(await db.from("research_apps").select("app_id, competitor_id").eq("brand_id", brand.id).returns<Pick<ResearchApp, "app_id" | "competitor_id">[]>(), "research_apps") ?? [];
  const own = brand.app_store_url ? parseAppStoreLink(brand.app_store_url)?.app_id : undefined;
  for (const c of competitors) {
    if (known.some((k) => k.competitor_id === c.id)) continue;
    const website = c.ads_competitor_identities.find((i) => i.kind === "website" && i.status === "confirmed")?.external_id ?? null;
    let match: ReturnType<typeof matchApp>;
    try {
      match = matchApp((await deps.store.search(shortName(c.name))).filter((a) => a.app_id !== own), { name: c.name, website });
    } catch (e) {
      // The reviews of the other apps are still worth reading.
      log.warn("App Store search failed", { competitor: c.id, error: (e as Error).message });
      continue;
    }
    if (!match) continue;
    const { app_id, name, developer, url } = match.app;
    // Added by link earlier, or removed: stays the way the person left it, now tied to the competitor.
    if (known.some((k) => k.app_id === app_id)) must(await db.from("research_apps").update({ competitor_id: c.id }).eq("brand_id", brand.id).eq("app_id", app_id).select("id"), "research_apps");
    else must(await db.from("research_apps").upsert({ brand_id: brand.id, competitor_id: c.id, app_id, name, developer, url, matched_by: match.by }, { onConflict: "brand_id,app_id", ignoreDuplicates: true }).select("id"), "research_apps");
    known.push({ app_id, competitor_id: c.id });
  }
}

/** One app after the other, to go easy on Apple. An app Apple won't answer for is skipped, unless it's all of them. */
export async function readReviews(deps: Pick<ResearchDeps, "db" | "store" | "now">, apps: ResearchApp[]): Promise<{ app_id: string; name: string; reviews: StoreReview[] }[]> {
  const out: { app_id: string; name: string; reviews: StoreReview[] }[] = [];
  let failure: Error | null = null;
  for (const app of apps) {
    try {
      const reviews = await deps.store.reviews(app.app_id);
      out.push({ app_id: app.app_id, name: shortName(app.name), reviews });
      must(await deps.db.from("research_apps").update({ reviews_read: reviews.length, last_read_at: (deps.now?.() ?? new Date()).toISOString() }).eq("id", app.id).select("id"), "research_apps");
    } catch (e) {
      failure = e as Error;
      log.warn("reading reviews failed", { app: app.app_id, error: failure.message });
    }
  }
  if (out.length === 0 && failure) throw failure;
  return out;
}

/** Called when the job has exhausted its retries. */
export async function markResearchJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "research_pain_points" || typeof payload.brand_id !== "string") return;
  await db.from("research_settings").upsert({ brand_id: payload.brand_id, running: false, last_error: message.slice(0, 500) }, { onConflict: "brand_id" });
}
