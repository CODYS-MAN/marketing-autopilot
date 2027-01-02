import {
  type AdIdea,
  analysisOfTop,
  AdIdeasSchema,
  type AdDraft,
  type AdDraftObject,
  type AdPlan,
  adSetParams,
  type AdsConnection,
  type AdsSync,
  type AnalysisContext,
  type AppStore,
  blindSpots,
  type Brand,
  campaignIssues,
  campaignParams,
  campaignsRequest,
  checkAccount,
  checkedAnalysis,
  checkedFindings,
  checkedIdeas,
  checkedScripts,
  type DraftCheck,
  draftLocked,
  findingsIssues,
  groupMessages,
  type IdeasContext,
  ideasIssues,
  ideasRequest,
  ideasSystem,
  MAX_IDEAS,
  minorUnits,
  normalName,
  parseAppStoreLink,
  pickSources,
  type PlanAd,
  type PlanAnalysis,
  PlanCampaignsSchema,
  PlanFindingsSchema,
  planRequest,
  planResearchRequest,
  planResearchSystem,
  PlanScriptsSchema,
  planSystem,
  repairRequest,
  REUSE_DAYS,
  scriptIssues,
  scriptsRequest,
  scriptsSystem,
  setupFromPlan,
  type TopAdsRow,
  shortName,
  variationsRequest,
  versionsRequest,
  websiteHost,
  withoutCampaigns,
} from "@ma/core";
import type { z } from "zod";
import type { StructuredRequest, StructuredStream, WebResearch } from "../claude";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import type { HandlerResult } from "../jobs";
import { withLock } from "../locks";
import { log } from "../log";
import { type MetaAdsApi, MetaAdsError } from "./meta-ads";
import { REACHED_COUNTRIES } from "./meta-library";

export interface PlanDeps {
  db: Db;
  claude: () => StructuredStream;
  research: () => WebResearch;
  model: string;
  /** Claude runs a workspace may start in 24 hours: all workspaces share one Claude account. */
  runsPerDay: number;
  meta: (token: string) => MetaAdsApi;
  store: Pick<AppStore, "lookUp" | "search" | "reviews">;
  now?: () => Date;
}

type PlanJob = { brand_id: string; plan_id: string };

const DAY_MS = 86_400_000;
const PAGE = 1000;
const MAX_ADS = 10_000;
/** Meta forgets a key after 7 days; from then on a retry could create a second campaign. */
const KEY_LIFE_MS = 6 * DAY_MS;
const RATE_LIMIT_WAIT_MS = 60 * 60_000;

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};
const nowOf = (deps: Pick<PlanDeps, "now">) => deps.now?.() ?? new Date();

async function load(db: Db, job: PlanJob): Promise<{ brand: Brand; plan: AdPlan } | null> {
  const brand = must(await db.from("brands").select("*").eq("id", job.brand_id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  // Always within the job's brand: the payload is written by a person.
  const plan = must(await db.from("ad_plans").select("*").eq("id", job.plan_id).eq("brand_id", job.brand_id).maybeSingle<AdPlan>(), "ad_plans");
  return plan && { brand, plan };
}

/** Nothing is rewritten under a campaign that is, or may be, in Meta. */
async function refuseIfLocked(db: Db, planId: string) {
  const [draft, objects] = await Promise.all([
    db.from("ad_drafts").select("status").eq("plan_id", planId).maybeSingle<Pick<AdDraft, "status">>(),
    db.from("ad_draft_objects").select("state").eq("plan_id", planId).returns<Pick<AdDraftObject, "state">[]>(),
  ]);
  if (draftLocked(must(draft, "ad_drafts"), must(objects, "ad_draft_objects") ?? [])) throw new PermanentJobError("This plan is already in Meta Ads. Start a new plan instead.");
}

/** A search for top ads costs a fraction of a run of a plan, so there may be more of them. */
const SEARCHES_PER_RUN = 3;

/** Counts this run, or refuses it. Searches for top ads have a limit of their own. */
export async function countRun(deps: Pick<PlanDeps, "db" | "runsPerDay" | "now">, brandId: string, kind: "analysis" | "scripts" | "ideas" | "audiences" | "top_ads") {
  const since = new Date(nowOf(deps).getTime() - DAY_MS).toISOString();
  const search = kind === "top_ads";
  const runs = deps.db.from("ad_plan_runs").select("id", { count: "exact", head: true }).eq("brand_id", brandId).gte("created_at", since);
  const { count, error } = await (search ? runs.eq("kind", "top_ads") : runs.neq("kind", "top_ads"));
  if (error) throw new Error(`ad_plan_runs: ${error.message}`);
  const limit = search ? deps.runsPerDay * SEARCHES_PER_RUN : deps.runsPerDay;
  if ((count ?? 0) >= limit) throw new PermanentJobError(`This workspace has used its ${limit} ${search ? "searches for top ads" : "plan runs"} for the last 24 hours. Try again tomorrow.`);
  must(await deps.db.from("ad_plan_runs").insert({ brand_id: brandId, kind, created_at: nowOf(deps).toISOString() }).select("id"), "ad_plan_runs");
}

/** One answer, and a second one if the first has faults a check can name. */
export async function askTwice<T extends z.ZodType>(deps: Pick<PlanDeps, "claude">, req: StructuredRequest<T>, issuesOf: (a: z.infer<T>) => string[]): Promise<z.infer<T>> {
  const first = await deps.claude()(req);
  const issues = issuesOf(first);
  if (issues.length === 0) return first;
  log.info("plan answer sent back", { issues: issues.length, first: issues[0] });
  const second = await deps.claude()({ ...req, messages: [...req.messages, { role: "assistant", content: JSON.stringify(first) }, { role: "user", content: repairRequest(issues) }] });
  return issuesOf(second).length <= issues.length ? second : first;
}

// ---------------------------------------------------------------------------------------------
// Steps 1 and 2: what competitors do, and three campaigns
// ---------------------------------------------------------------------------------------------

type Competitor = { id: string; name: string };

export async function loadAds(db: Db, brandId: string): Promise<PlanAd[]> {
  const ads: PlanAd[] = [];
  for (let from = 0; from < MAX_ADS; from += PAGE) {
    const page = must(
      await db
        .from("ads_library_ads")
        .select("id, competitor_id, provider, platform, external_id, bodies, link_titles, format, started_on, stops_on, active, reach_eu, reach_uk, reach_br, reach_by_country, reach_by_age, targeting, cta, landing_url, hook, link_url, last_seen_at")
        .eq("brand_id", brandId)
        .order("id")
        .range(from, from + PAGE - 1)
        .returns<PlanAd[]>(),
      "ads_library_ads",
    ) ?? [];
    ads.push(...page);
    if (page.length < PAGE) break;
  }
  return ads;
}

/** Reads the ads and the web, and works out what competitors do. Rivals it comes across are suggested on the Ads page. */
async function readCompetitors(deps: PlanDeps, brand: Brand, plan: AdPlan) {
  const { db } = deps;
  if (!brand.product_facts.trim()) throw new PermanentJobError("Describe your product in the brand kit first.");
  const all = must(await db.from("ads_competitors").select("id, name, status").eq("brand_id", brand.id).order("created_at").returns<(Competitor & { status: string })[]>(), "ads_competitors") ?? [];
  const competitors = all.filter((c) => c.status === "confirmed");
  if (competitors.length === 0) throw new PermanentJobError("Add your competitors on the Ads page first.");
  await countRun(deps, brand.id, "analysis");

  const ids = new Set(competitors.map((c) => c.id));
  const loaded = await loadAds(db, brand.id);
  const ads = loaded.filter((a) => ids.has(a.competitor_id));
  const { messages, withoutText } = groupMessages(ads, competitors);
  const silent = competitors.filter((c) => !ads.some((a) => a.competitor_id === c.id)).map((c) => shortName(c.name));
  const names = competitors.map((c) => shortName(c.name));

  const syncs = must(await db.from("ads_library_sync_latest").select("competitor_id, result").eq("brand_id", brand.id).returns<Pick<AdsSync, "competitor_id" | "result">[]>(), "ads_library_sync_latest") ?? [];
  const partial = competitors.filter((c) => syncs.some((s) => s.competitor_id === c.id && s.result === "partial")).map((c) => shortName(c.name));

  let notes = "";
  let pages: { title: string; url: string }[] = [];
  let researched = true;
  try {
    const r = await deps.research()({ model: deps.model, system: planResearchSystem(brand), prompt: planResearchRequest({ market: plan.market, audience: plan.audience, competitors: names }), maxSearches: 10, maxFetches: 6 });
    notes = r.text;
    pages = r.sources;
  } catch (e) {
    // The ads are the larger part, so the plan goes on without the web.
    researched = false;
    log.warn("plan research failed", { plan: plan.id, error: (e as Error).message });
  }
  if (messages.length === 0 && !notes) throw new Error("There are no ads to read yet, and the web research didn't work. Try again in a few minutes.");

  const connection = must(await db.from("ads_connections").select("status").eq("brand_id", brand.id).eq("kind", "meta_ad_library").maybeSingle<Pick<AdsConnection, "status">>(), "ads_connections");
  const starts = ads.map((a) => a.started_on).filter((d): d is string => !!d).sort();
  const hooks = messages.filter((m) => m.hook).length;
  const videos = ads.filter((a) => a.format === "video").length;
  const context: AnalysisContext = {
    brand,
    messages,
    sources: pickSources(pages),
    notes,
    silent,
    read: { competitors: competitors.length, ads: ads.length, in_market: ads.filter((a) => plan.market in a.reach_by_country).length, without_text: withoutText, hooks, by_hand: loaded.filter((a) => a.provider === "manual").length + loaded.filter((a) => a.hook).length, from: starts[0] ?? null, to: starts.at(-1) ?? null },
    unchecked: [
      ...blindSpots({ market: plan.market, covered: REACHED_COUNTRIES.includes(plan.market), hooks, videos, withoutText, connected: connection?.status === "connected", library: ads.some((a) => a.provider === "meta_ad_library"), partial }),
      ...(researched ? [] : ["The web: the search didn't work this time, so videos without ads are missing."]),
    ],
  };
  const ask = { model: deps.model, system: planSystem(brand), effort: "medium" as const, maxTokens: 32_000 };
  const question = { role: "user" as const, content: planRequest({ input: plan, messages, silent, partial, notes, sources: context.sources, competitors: names }) };
  const read = await askTwice(deps, { ...ask, messages: [question], schema: PlanFindingsSchema }, (a) => findingsIssues(a, context));
  await suggestMissed(db, brand.id, all, read.missed);
  log.info("competitors read", { plan: plan.id, ads: ads.length, messages: messages.length });
  return { ask, question, read, context, findings: checkedFindings(read, context) };
}

export async function handleAdsPlanAnalysis(deps: PlanDeps, job: PlanJob): Promise<void> {
  const { db } = deps;
  const found = await load(db, job);
  if (!found) return;
  const { brand, plan } = found;
  if (plan.kind !== "campaigns") throw new PermanentJobError("This plan is a list of ads.");
  await refuseIfLocked(db, plan.id);
  const { ask, question, read, context, findings } = await readCompetitors(deps, brand, plan);
  const ideas = await askTwice(
    deps,
    { ...ask, messages: [question, { role: "assistant", content: JSON.stringify(read) }, { role: "user", content: campaignsRequest(findings) }], schema: PlanCampaignsSchema },
    (a) => campaignIssues(a, context),
  );
  const analysis = checkedAnalysis(findings, ideas, context);
  if (analysis.campaigns.length === 0) throw new Error("Claude proposed no campaign. Try again.");
  // A new analysis has new campaigns: the old choice and its scripts no longer fit.
  must(await db.from("ad_plans").update({ analysis, analysed_at: nowOf(deps).toISOString(), chosen: null, scripts: null, running: null, last_error: null }).eq("id", plan.id).select("id"), "ad_plans");
  must(await db.from("ad_drafts").delete().eq("plan_id", plan.id).in("status", ["checking", "blocked", "ready", "failed"]).select("plan_id"), "ad_drafts");
  log.info("ad plan analysed", { plan: plan.id, patterns: analysis.patterns.length });
}

/** Rivals the research found go to the Ads page as suggestions; a person decides there. */
async function suggestMissed(db: Db, brandId: string, known: Competitor[], missed: { name: string; website: string; reason: string }[]) {
  const names = new Set(known.map((c) => normalName(shortName(c.name))));
  for (const m of missed.slice(0, 6)) {
    const name = m.name.replace(/\s+/g, " ").trim().slice(0, 200);
    const key = normalName(shortName(name));
    if (!key || names.has(key)) continue;
    names.add(key);
    const { error } = await db.from("ads_competitors").insert({ brand_id: brandId, name, input: websiteHost(m.website) ?? "", reason: m.reason.slice(0, 300), source: "suggested", status: "suggested" });
    if (error && !error.message.includes("duplicate key")) throw new Error(`ads_competitors: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Step 3: scripts for the chosen campaign
// ---------------------------------------------------------------------------------------------

export async function handleAdsPlanScripts(deps: PlanDeps, job: PlanJob): Promise<void> {
  const { db } = deps;
  const found = await load(db, job);
  if (!found) return;
  const { brand, plan } = found;
  const campaign = plan.chosen ? plan.analysis?.campaigns[plan.chosen - 1] : undefined;
  if (!plan.analysis || !plan.chosen || !campaign) throw new PermanentJobError("Choose a campaign first.");
  await refuseIfLocked(db, plan.id);
  await countRun(deps, brand.id, "scripts");
  const { messages, gaps } = plan.analysis;
  const cited = campaign.messages.map((n) => messages[n - 1]).filter((m) => !!m);
  // Copied words are looked for in every ad we know, not only in those Claude was shown.
  const ads = messages.map((m) => `${m.hook} ${m.text}`);
  const answer = await askTwice(
    deps,
    {
      model: deps.model,
      system: scriptsSystem(brand),
      messages: [{ role: "user", content: scriptsRequest({ input: plan, campaign, messages: cited.slice(0, 12), gaps, cta: brand.cta }) }],
      schema: PlanScriptsSchema,
      effort: "medium",
      maxTokens: 32_000,
    },
    (a) => scriptIssues(a, { brand, ads }),
  );
  const scripts = checkedScripts(answer, { brand, ads, campaign: plan.chosen, campaign_name: campaign.name });
  // Only if the choice is still the same: otherwise another job writes for the new one.
  must(await db.from("ad_plans").update({ scripts, running: null, last_error: null }).eq("id", plan.id).eq("chosen", plan.chosen).select("id"), "ad_plans");
  must(await db.from("ad_drafts").delete().eq("plan_id", plan.id).in("status", ["checking", "blocked", "ready", "failed"]).select("plan_id"), "ad_drafts");
  log.info("ad scripts written", { plan: plan.id, issues: scripts.issues.length });
}

// ---------------------------------------------------------------------------------------------
// "Suggest ads": single ads instead of campaigns
// ---------------------------------------------------------------------------------------------

const PAINS = 20;
const EARLIER = 30;

/**
 * An analysis from the last days for the same country, unless people have added something since. The ads are
 * the same whoever ours are for; one made for the same audience still comes first.
 */
async function recentAnalysis(deps: PlanDeps, plan: AdPlan): Promise<{ analysis: PlanAnalysis; analysed_at: string } | null> {
  const since = new Date(nowOf(deps).getTime() - REUSE_DAYS * DAY_MS).toISOString();
  const ads = () => deps.db.from("ads_library_ads").select("id", { count: "exact", head: true }).eq("brand_id", plan.brand_id);
  const count = (r: { count: number | null; error: { message: string } | null }, what: string) => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    return r.count ?? 0;
  };
  const [plans, rivals, manual, hooks] = await Promise.all([
    deps.db.from("ad_plans").select("audience, analysis, analysed_at").eq("brand_id", plan.brand_id).eq("market", plan.market).is("top_ad", null).gte("analysed_at", since).not("analysis", "is", null).order("analysed_at", { ascending: false }).limit(10).returns<{ audience: string; analysis: PlanAnalysis; analysed_at: string }[]>(),
    deps.db.from("ads_competitors").select("id", { count: "exact", head: true }).eq("brand_id", plan.brand_id).eq("status", "confirmed"),
    ads().eq("provider", "manual"),
    ads().neq("hook", ""),
  ]);
  const competitors = count(rivals, "ads_competitors");
  const byHand = count(manual, "ads_library_ads") + count(hooks, "ads_library_ads");
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const usable = (must(plans, "ad_plans") ?? []).filter((p) => p.analysis.read.competitors === competitors && p.analysis.read.by_hand === byHand);
  return usable.find((p) => same(p.audience, plan.audience)) ?? usable[0] ?? null;
}

export async function handleAdsPlanIdeas(deps: PlanDeps, job: PlanJob & { like?: number; fresh?: boolean }): Promise<void> {
  const { db } = deps;
  const found = await load(db, job);
  if (!found) return;
  const { brand, plan } = found;
  if (plan.kind !== "ads") throw new PermanentJobError("This plan has campaigns, not single ads.");
  await refuseIfLocked(db, plan.id);
  const existing = plan.ideas ?? [];
  const like = job.like === undefined ? null : existing.find((i) => i.n === job.like);
  if (like === undefined) throw new PermanentJobError("The ad to vary no longer exists.");
  if (existing.length >= MAX_IDEAS) throw new PermanentJobError(`This list already has ${MAX_IDEAS} ads. Start a new one.`);

  let { analysis } = plan;
  if (!analysis && plan.top_ad) {
    // The rest of the row was written by a person, so the ad itself comes from our own list.
    const { audience, kind, watch } = plan.top_ad;
    const row = must(await db.from("ads_top_ads").select("result").eq("brand_id", brand.id).eq("audience", audience).eq("kind", kind).maybeSingle<Pick<TopAdsRow, "result">>(), "ads_top_ads");
    const top = row?.result?.ads.find((a) => a.watch === watch);
    if (!top) throw new PermanentJobError("This ad is no longer in the list of top ads. Search again on the Audiences tab, and start from there.");
    analysis = analysisOfTop(top, plan.market);
    must(await db.from("ad_plans").update({ analysis, analysed_at: nowOf(deps).toISOString() }).eq("id", plan.id).select("id"), "ad_plans");
  } else if (!analysis) {
    const recent = job.fresh ? null : await recentAnalysis(deps, plan);
    if (recent) analysis = { ...recent.analysis, summary: "", campaigns: [], first: 1, first_reason: "" };
    else {
      const { findings, context } = await readCompetitors(deps, brand, plan);
      analysis = withoutCampaigns(findings, context);
    }
    // Saved right away: it's the expensive part, and a second try goes on from here.
    must(await db.from("ad_plans").update({ analysis, analysed_at: recent?.analysed_at ?? nowOf(deps).toISOString() }).eq("id", plan.id).select("id"), "ad_plans");
  }
  await countRun(deps, brand.id, "ideas");

  const [pains, others] = await Promise.all([
    db.from("pain_points").select("description, audiences!inner(active)").eq("brand_id", brand.id).eq("active", true).eq("audiences.active", true).order("created_at", { ascending: false }).limit(PAINS).returns<{ description: string }[]>(),
    db.from("ad_plans").select("ideas").eq("brand_id", brand.id).eq("kind", "ads").neq("id", plan.id).not("ideas", "is", null).order("created_at", { ascending: false }).limit(5).returns<{ ideas: AdIdea[] }[]>(),
  ]);
  const earlier = [...existing, ...(must(others, "ad_plans") ?? []).flatMap((p) => p.ideas)].slice(0, EARLIER);
  const top = like ? null : plan.top_ad;
  const context: IdeasContext = { brand, analysis, ads: [...analysis.messages.map((m) => `${m.hook} ${m.text}`), ...(plan.top_ad?.seen ? [plan.top_ad.seen] : [])], like, top };
  const input = { input: plan, analysis, pains: (must(pains, "pain_points") ?? []).map((p) => p.description), earlier, cta: brand.cta };
  const answer = await askTwice(
    deps,
    {
      model: deps.model,
      system: ideasSystem(brand),
      messages: [{ role: "user", content: like ? variationsRequest({ ...input, like }) : top ? versionsRequest({ ...input, top }) : ideasRequest(input) }],
      schema: AdIdeasSchema,
      effort: "medium",
      maxTokens: 32_000,
    },
    (a) => ideasIssues(a, context),
  );
  const { summary, ideas } = checkedIdeas(answer, context, existing);
  if (ideas.length === 0) throw new Error("Claude suggested no ad. Try again.");
  must(
    await db.from("ad_plans").update({ ideas: [...existing, ...ideas], ...(like ? {} : { analysis: { ...analysis, summary } }), running: null, last_error: null }).eq("id", plan.id).select("id"),
    "ad_plans",
  );
  log.info("ads suggested", { plan: plan.id, ads: ideas.length, issues: ideas.reduce((n, i) => n + i.issues.length, 0) });
}

// ---------------------------------------------------------------------------------------------
// Step 4: the draft in Meta Ads
// ---------------------------------------------------------------------------------------------

type Meta = { api: MetaAdsApi; connectionId: string };

async function openMeta(deps: PlanDeps, brandId: string): Promise<Meta | null> {
  const c = must(await deps.db.from("ads_connections").select("id, status, expires_at").eq("brand_id", brandId).eq("kind", "meta_ads").maybeSingle<Pick<AdsConnection, "id" | "status" | "expires_at">>(), "ads_connections");
  if (!c || c.status !== "connected") return null;
  if (c.expires_at && new Date(c.expires_at) <= nowOf(deps)) {
    await needsLogin(deps.db, c.id, "The Meta login has expired.");
    return null;
  }
  const token = must(await deps.db.rpc("get_ads_token", { p_connection_id: c.id }), "get_ads_token") as string | null;
  return token ? { api: deps.meta(token), connectionId: c.id } : null;
}

async function needsLogin(db: Db, id: string, message: string) {
  must(await db.from("ads_connections").update({ status: "needs_reauth", last_error: message.slice(0, 500) }).eq("id", id).select("id"), "ads_connections");
}

const NOT_CONNECTED: DraftCheck = {
  key: "connection",
  state: "missing",
  title: "Your ad account is connected",
  detail: "Meta isn't connected, or the login ended.",
  fix: "Connect Meta Ads as an owner of the workspace, or enter the setup by hand.",
};

async function loadDraft(db: Db, planId: string): Promise<AdDraft | null> {
  return must(await db.from("ad_drafts").select("*").eq("plan_id", planId).maybeSingle<AdDraft>(), "ad_drafts");
}

export async function handleAdsDraftCheck(deps: PlanDeps, job: PlanJob): Promise<HandlerResult> {
  const { db } = deps;
  const found = await load(db, job);
  const draft = found && (await loadDraft(db, found.plan.id));
  if (!found || !draft || draft.status !== "checking") return;
  const { brand, plan } = found;
  const hand = setupFromPlan({ brand: brand.name, plan });
  if (!hand) throw new PermanentJobError(plan.kind === "ads" ? "Pick the ads and set a budget first." : "Write the scripts first.");
  const save = async (checks: DraftCheck[], setup: AdDraft["setup"]) =>
    must(await db.from("ad_drafts").update({ status: setup ? "ready" : "blocked", checks, setup, checked_at: nowOf(deps).toISOString(), last_error: null }).eq("plan_id", plan.id).eq("status", "checking").select("plan_id"), "ad_drafts");

  const meta = await openMeta(deps, brand.id);
  if (!meta) return void (await save([NOT_CONNECTED], null));
  if (!plan.ad_account_id) {
    return void (await save([{ key: "account", state: "missing", title: "Your ad account is known", detail: "This plan has no ad account ID.", fix: "Add the ad account ID to the plan. It's the number after act= in the address of Ads Manager." }], null));
  }
  let facts: Awaited<ReturnType<MetaAdsApi["facts"]>>;
  try {
    facts = await meta.api.facts(plan.ad_account_id);
  } catch (e) {
    if (!(e instanceof MetaAdsError)) throw e;
    if (e.reason === "rate_limited") return { type: "retry", reason: e.message, delayMs: RATE_LIMIT_WAIT_MS };
    if (e.reason === "temporary") throw e;
    // Meta gives the same answer for an ended login, an account of somebody else, and an app that isn't approved.
    await save([{ key: "account", state: "missing", title: "We may use your ad account", detail: `Meta said: "${e.message}"`, fix: "Check the ad account ID, and that the Facebook account you connected can manage this ad account. Then connect Meta Ads again." }], null);
    return;
  }
  const link = plan.app_store_url ? parseAppStoreLink(plan.app_store_url) : null;
  const min_os = link ? await deps.store.lookUp(link.app_id, link.country).then((a) => a?.min_os ?? null).catch(() => null) : null;
  const { checks, setup } = checkAccount({ plan, hand, start_on: draft.start_on, facts, min_os, now: nowOf(deps) });
  await save([{ ...NOT_CONNECTED, state: "ok", detail: "", fix: "" }, ...checks], setup);
}

/** Creates what an owner approved: one new campaign and its ad sets, paused. Can be cut off and repeated at any point. */
export async function handleAdsDraftCreate(deps: PlanDeps, job: PlanJob): Promise<HandlerResult> {
  return withLock(`ad-draft:${job.plan_id}`, () => createDraft(deps, job));
}

async function createDraft(deps: PlanDeps, job: PlanJob): Promise<HandlerResult> {
  const { db } = deps;
  const found = await load(db, job);
  const draft = found && (await loadDraft(db, found.plan.id));
  if (!found || !draft || draft.status !== "approved") return;
  const { plan } = found;
  const setup = draft.setup;
  if (!setup || draft.approved_hash !== draft.setup_hash) throw new PermanentJobError("This setup was not approved.");
  if (new Date(setup.start_time) <= nowOf(deps)) throw new PermanentJobError("The start date has passed. Check the account again with a later one.");
  const meta = await openMeta(deps, plan.brand_id);
  if (!meta) throw new PermanentJobError("Meta Ads isn't connected any more. Connect it again, then try again.");

  const wanted = [{ kind: "campaign", position: 1, name: setup.campaign }, ...setup.ad_sets.map((s, i) => ({ kind: "adset", position: i + 1, name: s.name }))];
  must(await db.from("ad_draft_objects").upsert(wanted.map((w) => ({ ...w, plan_id: plan.id, brand_id: plan.brand_id })), { onConflict: "plan_id,kind,position", ignoreDuplicates: true }).select("id"), "ad_draft_objects");
  const objects = must(await db.from("ad_draft_objects").select("*").eq("plan_id", plan.id).order("position").returns<AdDraftObject[]>(), "ad_draft_objects") ?? [];
  const account = setup.account.id;

  const make = async (o: AdDraftObject, what: "campaigns" | "adsets", params: ReturnType<typeof campaignParams>): Promise<string> => {
    if (o.state === "created" && o.external_id) return o.external_id;
    const update = async (row: Partial<AdDraftObject>) => must(await db.from("ad_draft_objects").update(row).eq("id", o.id).select("id"), "ad_draft_objects");
    if (o.state === "sent" && o.sent_at && nowOf(deps).getTime() - new Date(o.sent_at).getTime() > KEY_LIFE_MS) {
      throw new PermanentJobError(`It isn't clear whether "${o.name}" was created. Look for it in Ads Manager before you start a new plan.`);
    }
    if (o.state !== "sent") {
      await meta.api.validate(account, what, params);
      // Before the call: if the answer gets lost, we know that Meta may have it.
      await update({ state: "sent", sent_at: nowOf(deps).toISOString() });
    }
    try {
      const external_id = await meta.api.create(account, what, params, o.id);
      await update({ state: "created", external_id });
      return external_id;
    } catch (e) {
      if (e instanceof MetaAdsError && e.reason !== "temporary") await update({ state: "refused" });
      throw e;
    }
  };

  try {
    const campaignId = await make(objects.find((o) => o.kind === "campaign")!, "campaigns", campaignParams(setup));
    const adSetIds: string[] = [];
    for (const [i] of setup.ad_sets.entries()) adSetIds.push(await make(objects.find((o) => o.kind === "adset" && o.position === i + 1)!, "adsets", adSetParams(setup, i, campaignId)));

    // What Meta really has now, not what we asked for.
    const [campaign, ...sets] = [await meta.api.readCampaign(campaignId), ...(await Promise.all(adSetIds.map((id) => meta.api.readAdSet(id))))] as [Awaited<ReturnType<MetaAdsApi["readCampaign"]>>, ...Awaited<ReturnType<MetaAdsApi["readAdSet"]>>[]];
    const budget = sets.reduce((n, s) => n + (s.lifetime_budget ?? Infinity), 0);
    if (campaign.status !== "PAUSED" || sets.some((s) => s.status !== "PAUSED")) throw new PermanentJobError("Meta doesn't show everything as paused. Open Ads Manager now and check the campaign.");
    if (budget > Math.round(setup.total_budget * minorUnits(setup.currency))) throw new PermanentJobError("The budget in Meta is higher than in your plan. Check the campaign in Ads Manager before you switch it on.");
    must(await db.from("ad_drafts").update({ status: "created", last_error: null }).eq("plan_id", plan.id).select("plan_id"), "ad_drafts");
    const { error } = await db.from("audit_log").insert({ owner_id: found.brand.owner_id, actor: "worker", action: "ad_draft_created", entity: "ad_plan", entity_id: plan.id, data: { account, campaign: campaignId, ad_sets: adSetIds, status: "PAUSED" } });
    if (error) log.error("audit log failed", { plan: plan.id, error: error.message });
    log.info("ad draft created, paused", { plan: plan.id, ad_sets: adSetIds.length });
  } catch (e) {
    if (!(e instanceof MetaAdsError)) throw e;
    if (e.reason === "rate_limited") return { type: "retry", reason: e.message, delayMs: RATE_LIMIT_WAIT_MS };
    if (e.reason === "needs_reauth") {
      await needsLogin(db, meta.connectionId, e.message);
      throw new PermanentJobError(`Meta didn't allow it: "${e.message}"`);
    }
    if (e.reason === "refused") throw new PermanentJobError(`Meta refused the setup: "${e.message}"`);
    throw e;
  }
}

/** Called when a job has exhausted its retries. */
export async function markPlanJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  const { brand_id, plan_id } = payload;
  if (typeof brand_id !== "string" || typeof plan_id !== "string") return;
  const last_error = message.slice(0, 1000);
  if (type === "ads_plan_analysis" || type === "ads_plan_scripts" || type === "ads_plan_ideas") await db.from("ad_plans").update({ running: null, last_error }).eq("id", plan_id).eq("brand_id", brand_id);
  if (type === "ads_draft_check") await db.from("ad_drafts").update({ status: "blocked", setup: null, last_error }).eq("plan_id", plan_id).eq("brand_id", brand_id).eq("status", "checking");
  if (type === "ads_draft_create") await db.from("ad_drafts").update({ status: "failed", last_error }).eq("plan_id", plan_id).eq("brand_id", brand_id).eq("status", "approved");
}
