import {
  type AdLibraryProvider,
  type AdsCompetitor,
  type AdsConnection,
  type AdsIdentity,
  adsResearchSystem,
  type AdsSettings,
  AdsSummarySchema,
  type Brand,
  CompetitorLookupSchema,
  CompetitorSuggestionsSchema,
  competitorsRequest,
  competitorsResearchRequest,
  hasText,
  isSharedHost,
  type LibraryAdRow,
  lookupRequest,
  lookupResearchRequest,
  mergeAdvertisers,
  normalName,
  patternsOf,
  pickPage,
  type ProviderResult,
  shortName,
  SUGGESTIONS_AT_ONCE,
  SUMMARY_ADS,
  SUMMARY_MIN_ADS,
  summaryRequest,
  summarySystem,
  websiteHost,
} from "@ma/core";
import { createHash } from "node:crypto";
import type { StructuredStream, WebResearch } from "../claude";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import type { HandlerResult } from "../jobs";
import { withLock } from "../locks";
import { log } from "../log";

export interface AdsDeps {
  db: Db;
  claude: () => StructuredStream;
  research: () => WebResearch;
  /** Reads the web and picks competitors. */
  model: string;
  /** Describes patterns in ads (cheaper). */
  summaryModel: string;
  /** The ad library, for a person's token. */
  library: (token: string) => AdLibraryProvider;
  /** Made-up ads instead of a library; needs no connection. */
  sample: AdLibraryProvider | null;
  now?: () => Date;
}

type CompetitorJob = { brand_id: string; competitor_id: string };

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};
const nowOf = (deps: AdsDeps) => deps.now?.() ?? new Date();

async function loadBrand(db: Db, id: string): Promise<Brand> {
  const brand = must(await db.from("brands").select("*").eq("id", id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  return brand;
}

/** Always within the job's brand: the payload is written by a person. */
async function loadCompetitor(db: Db, job: CompetitorJob): Promise<AdsCompetitor | null> {
  return must(await db.from("ads_competitors").select("*").eq("id", job.competitor_id).eq("brand_id", job.brand_id).eq("status", "confirmed").maybeSingle<AdsCompetitor>(), "ads_competitors");
}

async function loadIdentities(db: Db, competitorId: string): Promise<AdsIdentity[]> {
  return must(await db.from("ads_competitor_identities").select("*").eq("competitor_id", competitorId).returns<AdsIdentity[]>(), "identities") ?? [];
}

async function enqueue(db: Db, type: string, payload: CompetitorJob & { page_only?: boolean }, key: string, ownerId: string | null, runAt?: Date) {
  const { error } = await db.from("jobs").insert({ type, payload, dedupe_key: `${key}:${payload.competitor_id}`, owner_id: ownerId, max_attempts: 3, ...(runAt ? { run_at: runAt.toISOString() } : {}) });
  // Already queued or running: that job does the work.
  if (error && !error.message.includes("duplicate key")) throw new Error(`enqueue ${type}: ${error.message}`);
}

// ---------------------------------------------------------------------------------------------
// The library, with the connection's state kept up to date
// ---------------------------------------------------------------------------------------------

export type Library = { provider: AdLibraryProvider; connection: AdsConnection | null };

/** The brand's ad library: ready, not connected (null), or closed until a certain time. */
export async function openLibrary(deps: AdsDeps, brandId: string): Promise<Library | { waitUntil: Date } | null> {
  if (deps.sample) return { provider: deps.sample, connection: null };
  const { db } = deps;
  const c = must(
    await db.from("ads_connections").select("id, brand_id, kind, status, expires_at, last_error, rate_limited_until").eq("brand_id", brandId).eq("kind", "meta_ad_library").maybeSingle<AdsConnection>(),
    "ads_connections",
  );
  if (!c || c.status !== "connected") return null;
  const now = nowOf(deps);
  if (c.expires_at && new Date(c.expires_at) <= now) {
    await needsLogin(db, c.id, "The Meta login has expired.");
    return null;
  }
  if (c.rate_limited_until && new Date(c.rate_limited_until) > now) return { waitUntil: new Date(c.rate_limited_until) };
  const token = must(await db.rpc("get_ads_token", { p_connection_id: c.id }), "get_ads_token") as string | null;
  if (!token) {
    await needsLogin(db, c.id, "The Meta login is missing.");
    return null;
  }
  return { provider: deps.library(token), connection: c };
}

async function needsLogin(db: Db, id: string, message: string) {
  must(await db.from("ads_connections").update({ status: "needs_reauth", last_error: message }).eq("id", id).select("id"), "ads_connections");
}

/** One call at a time per connection, and what the answer means for the connection. */
export async function ask<T>(deps: AdsDeps, lib: Library, call: (p: AdLibraryProvider) => Promise<ProviderResult<T>>): Promise<ProviderResult<T>> {
  const r = await withLock(`ads-library:${lib.connection?.id ?? "sample"}`, () => call(lib.provider));
  if (r.ok || !lib.connection) return r;
  if (r.reason === "rate_limited") {
    must(await deps.db.from("ads_connections").update({ rate_limited_until: r.retryAt.toISOString() }).eq("id", lib.connection.id).select("id"), "ads_connections");
  }
  if (r.reason === "needs_reauth") await needsLogin(deps.db, lib.connection.id, r.message);
  return r;
}

// ---------------------------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------------------------

export async function handleAdsFindCompetitors(deps: AdsDeps, payload: { brand_id: string }): Promise<HandlerResult> {
  const { db } = deps;
  const brand = await loadBrand(db, payload.brand_id);
  const settings = must(await db.from("ads_settings").select("*").eq("brand_id", brand.id).maybeSingle<AdsSettings>(), "ads_settings");
  const website = settings?.website ?? null;
  if (!website && !brand.product_facts.trim()) throw new PermanentJobError("Add your website, or describe the product in the brand kit.");
  // Removed ones count as known, so they don't come back.
  const existing = must(await db.from("ads_competitors").select("name, input").eq("brand_id", brand.id).returns<Pick<AdsCompetitor, "name" | "input">[]>(), "ads_competitors") ?? [];
  const known = existing.map((e) => (e.input && e.input !== e.name ? `${e.name} (${e.input})` : e.name));

  const found = await deps.research()({ model: deps.model, system: adsResearchSystem(brand), prompt: competitorsResearchRequest({ website, known }), maxSearches: 8, maxFetches: 6 });
  const { competitors } = await deps.claude()({
    model: deps.model,
    system: adsResearchSystem(brand),
    messages: [{ role: "user", content: competitorsRequest({ notes: found.text, known }) }],
    schema: CompetitorSuggestionsSchema,
    effort: "medium",
    maxTokens: 8000,
  });

  const names = new Set([brand.name, ...existing.map((e) => e.name)].map(normalName));
  const hosts = new Set([website, ...existing.map((e) => websiteHost(e.input))].filter((h): h is string => !!h));
  const rows = [];
  for (const c of competitors.slice(0, SUGGESTIONS_AT_ONCE)) {
    const name = c.name.trim().slice(0, 200);
    const host = seenHost(c.website, found);
    if (!name || !normalName(name) || names.has(normalName(name)) || (host && hosts.has(host))) continue;
    names.add(normalName(name));
    if (host) hosts.add(host);
    rows.push({ brand_id: brand.id, name, input: host ?? "", reason: c.reason.trim().slice(0, 300), source: "suggested", status: "suggested" });
  }
  // One by one, so a name someone added in the meantime doesn't lose the others.
  for (const row of rows) {
    const { error } = await db.from("ads_competitors").insert(row);
    if (error && !error.message.includes("duplicate key")) throw new Error(`save suggestions: ${error.message}`);
  }
  must(await db.from("ads_settings").upsert({ brand_id: brand.id, finding_competitors: false, last_error: rows.length ? null : "The search found no new competitors." }, { onConflict: "brand_id" }).select("brand_id"), "ads_settings");
  log.info("competitors suggested", { brand: brand.id, proposed: competitors.length, added: rows.length });
  return { type: "done" };
}

/** A website only if the research really came across it. */
function seenHost(text: string, research: { text: string; sources: { url: string }[] }): string | null {
  const host = websiteHost(text);
  if (!host || isSharedHost(host)) return null;
  return research.text.toLowerCase().includes(host) || research.sources.some((s) => websiteHost(s.url) === host) ? host : null;
}

// ---------------------------------------------------------------------------------------------
// Who is it?
// ---------------------------------------------------------------------------------------------

type NewIdentity = Pick<AdsIdentity, "kind" | "external_id" | "name" | "evidence" | "status">;

async function addIdentities(db: Db, job: CompetitorJob, rows: NewIdentity[]) {
  if (rows.length === 0) return;
  // What a person already confirmed or rejected stays as it is.
  const { error } = await db
    .from("ads_competitor_identities")
    .upsert(rows.map((r) => ({ ...r, brand_id: job.brand_id, competitor_id: job.competitor_id })), { onConflict: "competitor_id,kind,external_id", ignoreDuplicates: true });
  if (error) throw new Error(`save identities: ${error.message}`);
}

export async function handleAdsLookUpCompetitor(deps: AdsDeps, job: CompetitorJob & { page_only?: boolean }): Promise<HandlerResult> {
  const { db } = deps;
  const brand = await loadBrand(db, job.brand_id);
  let competitor = await loadCompetitor(db, job);
  if (!competitor) return { type: "done" };
  const has = (ids: AdsIdentity[], kind: AdsIdentity["kind"]) => ids.some((i) => i.kind === kind && i.status !== "rejected");
  let ids = await loadIdentities(db, competitor.id);

  if (!job.page_only && !(has(ids, "website") && has(ids, "tiktok_advertiser"))) {
    competitor = await researchCompetitor(deps, brand, competitor, ids);
    ids = await loadIdentities(db, competitor.id);
  }

  const confirmed = (kind: AdsIdentity["kind"]) => ids.filter((i) => i.kind === kind && i.status === "confirmed");
  let page = confirmed("facebook_page").length > 0;
  if (!page) {
    const lib = await openLibrary(deps, brand.id);
    let wait: Date | null = lib && "waitUntil" in lib ? lib.waitUntil : null;
    if (lib && "provider" in lib) {
      const website = confirmed("website")[0]?.external_id ?? null;
      const lists = [];
      for (const terms of new Set([competitor.name, shortName(competitor.name), website].filter((t): t is string => !!t))) {
        const r = await ask(deps, lib, (p) => p.findAdvertisers(terms));
        if (r.ok) lists.push(r.data);
        else if (r.reason === "rate_limited") wait = r.retryAt;
        else if (r.reason === "temporary") return { type: "retry", reason: r.message };
        if (!r.ok) break;
      }
      if (!wait) {
        const rejected = new Set(ids.filter((i) => i.kind === "facebook_page" && i.status === "rejected").map((i) => i.external_id));
        const m = pickPage(mergeAdvertisers(lists).filter((p) => !rejected.has(p.id)), { name: competitor.name, website });
        if (m.kind === "match") {
          await addIdentities(db, job, [{ kind: "facebook_page", external_id: m.page.id, name: m.page.name, evidence: m.evidence, status: "confirmed" }]);
          page = true;
        } else if (m.kind === "choose") {
          await addIdentities(db, job, m.pages.map((p) => ({ kind: "facebook_page", external_id: p.id, name: p.name, evidence: `${p.ads} matching ad${p.ads === 1 ? "" : "s"}${p.domains.length ? `, linking to ${p.domains.slice(0, 3).join(", ")}` : ""}`, status: "candidate" })));
        }
      }
    }
    if (wait) {
      // The rest is saved; only the Page search has to wait for Meta.
      if (job.page_only) return { type: "reschedule", runAt: wait };
      await enqueue(db, "ads_look_up_competitor", { brand_id: job.brand_id, competitor_id: job.competitor_id, page_only: true }, "ads-page", brand.owner_id, wait);
    }
  }
  must(await db.from("ads_competitors").update({ lookup: "done", lookup_error: null }).eq("id", competitor.id).select("id"), "ads_competitors");
  if (page) await enqueue(db, "ads_sync_library", { brand_id: job.brand_id, competitor_id: job.competitor_id }, "ads-sync", brand.owner_id);
  return { type: "done" };
}

/** Website and TikTok name from the web. Several possible companies become candidates to choose from. */
async function researchCompetitor(deps: AdsDeps, brand: Brand, c: AdsCompetitor, ids: AdsIdentity[]): Promise<AdsCompetitor> {
  const { db } = deps;
  const site = ids.find((i) => i.kind === "website" && i.status === "confirmed")?.external_id;
  const who = { name: c.name, input: [c.input || c.name, site && site !== c.input ? site : ""].filter(Boolean).join(", ") };
  const found = await deps.research()({ model: deps.model, system: adsResearchSystem(brand), prompt: lookupResearchRequest(who), effort: "low", maxSearches: 4, maxFetches: 3 });
  const { candidates } = await deps.claude()({
    model: deps.model,
    system: adsResearchSystem(brand),
    messages: [{ role: "user", content: lookupRequest({ ...who, notes: found.text }) }],
    schema: CompetitorLookupSchema,
    effort: "low",
    maxTokens: 4000,
  });
  const rejected = new Set(ids.filter((i) => i.status === "rejected").map((i) => `${i.kind}:${i.external_id}`));
  const pick = (kind: "website" | "tiktok_advertiser", value: (x: (typeof candidates)[number]) => string | null): NewIdentity[] => {
    if (ids.some((i) => i.kind === kind && i.status === "confirmed")) return [];
    const byId = new Map<string, NewIdentity>();
    for (const x of candidates.slice(0, 6)) {
      const external_id = value(x);
      if (!external_id || byId.has(external_id) || rejected.has(`${kind}:${external_id}`)) continue;
      byId.set(external_id, { kind, external_id, name: x.name.trim().slice(0, 200), evidence: x.evidence.trim().slice(0, 300), status: "candidate" });
    }
    const all = [...byId.values()];
    return all.length === 1 ? [{ ...all[0]!, status: "confirmed" }] : all;
  };
  await addIdentities(db, { brand_id: c.brand_id, competitor_id: c.id }, [
    ...pick("website", (x) => seenHost(x.website, found)),
    ...pick("tiktok_advertiser", (x) => x.tiktok_name.trim().replace(/^@/, "").slice(0, 200) || null),
  ]);

  // A pasted link only gave a rough name; use the real one if it's clear who this is.
  const name = candidates.length === 1 ? candidates[0]!.name.trim().slice(0, 200) : "";
  if (!name || name === c.name || c.source === "suggested") return c;
  const { error } = await db.from("ads_competitors").update({ name }).eq("id", c.id);
  if (error && !error.message.includes("duplicate key")) throw new Error(`rename: ${error.message}`);
  return error ? c : { ...c, name };
}

// ---------------------------------------------------------------------------------------------
// Ads
// ---------------------------------------------------------------------------------------------

const ROWS_PER_CALL = 200;

export async function handleAdsSyncLibrary(deps: AdsDeps, job: CompetitorJob): Promise<HandlerResult> {
  const { db } = deps;
  const competitor = await loadCompetitor(db, job);
  if (!competitor) return { type: "done" };
  const pages = (await loadIdentities(db, competitor.id)).filter((i) => i.kind === "facebook_page" && i.status === "confirmed").map((i) => i.external_id);
  const library = () => db.from("ads_library_ads").delete().eq("competitor_id", competitor.id).neq("provider", "manual");
  if (pages.length === 0) {
    // Its Page turned out to be the wrong one: so were its ads.
    must(await library().select("id"), "delete ads");
    await summarizeNext(db, job);
    return { type: "done" };
  }
  const lib = await openLibrary(deps, job.brand_id);
  if (!lib) return { type: "done" };
  if ("waitUntil" in lib) return { type: "reschedule", runAt: lib.waitUntil };

  const startedAt = nowOf(deps).toISOString();
  const r = await ask(deps, lib, (p) => p.listAds(pages));
  const report = async (row: Record<string, unknown>) => must(await db.from("ads_library_syncs").insert({ brand_id: job.brand_id, competitor_id: competitor.id, finished_at: nowOf(deps).toISOString(), ...row }).select("id"), "save refresh");
  if (!r.ok) {
    if (r.reason === "temporary") return { type: "retry", reason: r.message };
    await report({ result: r.reason, note: r.message, ...(r.reason === "rate_limited" ? { retry_at: r.retryAt.toISOString() } : {}) });
    return r.reason === "rate_limited" ? { type: "reschedule", runAt: r.retryAt } : { type: "done" };
  }

  const { ads, incomplete } = r.data;
  const provider = lib.provider.id;
  const formats = new Map<string, LibraryAdRow["format"]>();
  if (ads.some((a) => a.format === null)) {
    for (let from = 0; ; from += 1000) {
      const known = must(
        await db.from("ads_library_ads").select("external_id, format").eq("competitor_id", competitor.id).eq("provider", provider).not("format", "is", null).order("id").range(from, from + 999).returns<Pick<LibraryAdRow, "external_id" | "format">[]>(),
        "known formats",
      );
      for (const k of known) formats.set(k.external_id, k.format);
      if (known.length < 1000) break;
    }
  }
  // Only what the library says: the button and landing page people filled in stay.
  const rows = ads.map((a) => ({ ...a, format: a.format ?? formats.get(a.external_id) ?? null, brand_id: job.brand_id, competitor_id: competitor.id, provider, last_seen_at: startedAt }));
  for (let i = 0; i < rows.length; i += ROWS_PER_CALL) {
    must(await db.from("ads_library_ads").upsert(rows.slice(i, i + ROWS_PER_CALL), { onConflict: "competitor_id,provider,external_id" }).select("id"), "save ads");
  }
  // Ads of Pages that no longer count, and made-up ads once there are real ones.
  must(await library().or(`provider.neq.${provider},page_id.is.null,page_id.not.in.(${pages.join(",")})`).select("id"), "tidy up ads");
  if (!incomplete) {
    // Gone from the library (older than a year, or removed): keep it, but it no longer runs.
    must(await db.from("ads_library_ads").update({ active: false }).eq("competitor_id", competitor.id).eq("provider", provider).eq("active", true).lt("last_seen_at", startedAt).select("id"), "end ads");
  }
  await report({ result: incomplete ? "partial" : "ok", ads_found: ads.length, note: incomplete });
  await summarizeNext(db, job);
  return { type: "done" };
}

const summarizeNext = (db: Db, job: CompetitorJob) => enqueue(db, "ads_summarize", { brand_id: job.brand_id, competitor_id: job.competitor_id }, "ads-summary", null);

/** Daily. Competitors without a Page or a working connection are left out. */
export async function handleAdsSyncAll(deps: AdsDeps): Promise<{ started: number }> {
  const { db } = deps;
  const connected = deps.sample
    ? null
    : new Set((must(await db.from("ads_connections").select("brand_id").eq("kind", "meta_ad_library").eq("status", "connected").returns<{ brand_id: string }[]>(), "ads_connections") ?? []).map((c) => c.brand_id));
  const rows = must(
    await db
      .from("ads_competitor_identities")
      .select("competitor_id, brand_id, ads_competitors!inner(status)")
      .eq("kind", "facebook_page")
      .eq("status", "confirmed")
      .eq("ads_competitors.status", "confirmed")
      .returns<{ competitor_id: string; brand_id: string }[]>(),
    "identities",
  ) ?? [];
  const due = new Map(rows.filter((r) => !connected || connected.has(r.brand_id)).map((r) => [r.competitor_id, r.brand_id]));
  // A minute apart: they take turns at the library, and waiting ones would keep posts from going out.
  const start = nowOf(deps).getTime();
  let i = 0;
  for (const [competitor_id, brand_id] of due) await enqueue(db, "ads_sync_library", { brand_id, competitor_id }, "ads-sync", null, new Date(start + i++ * 60_000));
  return { started: due.size };
}

// ---------------------------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------------------------

export async function handleAdsSummarize(deps: AdsDeps, job: CompetitorJob): Promise<HandlerResult> {
  const { db } = deps;
  const competitor = await loadCompetitor(db, job);
  if (!competitor) return { type: "done" };
  // Running ads first, then the most recent past ones.
  const all = must(
    await db.from("ads_library_ads").select("id, bodies, link_titles, link_descriptions, cta").eq("competitor_id", competitor.id)
      .order("active", { ascending: false }).order("started_on", { ascending: false, nullsFirst: false }).order("id").limit(SUMMARY_ADS * 2)
      .returns<Pick<LibraryAdRow, "id" | "bodies" | "link_titles" | "link_descriptions" | "cta">[]>(),
    "ads",
  ) ?? [];
  const ads = all.filter(hasText).slice(0, SUMMARY_ADS);
  const input_hash = createHash("sha256").update(JSON.stringify(ads)).digest("hex");
  const old = must(await db.from("ads_competitor_summaries").select("input_hash, last_error").eq("competitor_id", competitor.id).maybeSingle<{ input_hash: string; last_error: string | null }>(), "summary");
  if (old?.input_hash === input_hash && !old.last_error) return { type: "done" };

  const s =
    ads.length < SUMMARY_MIN_ADS
      ? { angles: [], offers: [] }
      : await deps.claude()({ model: deps.summaryModel, system: summarySystem, messages: [{ role: "user", content: summaryRequest(competitor.name, ads) }], schema: AdsSummarySchema, effort: "low", maxTokens: 8000 });
  must(
    await db
      .from("ads_competitor_summaries")
      .upsert({ competitor_id: competitor.id, brand_id: competitor.brand_id, angles: patternsOf(s.angles, ads), offers: patternsOf(s.offers, ads), ads_read: ads.length, input_hash, last_error: null, written_at: nowOf(deps).toISOString() }, { onConflict: "competitor_id" })
      .select("competitor_id"),
    "save summary",
  );
  return { type: "done" };
}

/** Called when an ads job has exhausted its retries. */
export async function markAdsJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  const { brand_id, competitor_id } = payload;
  if (typeof brand_id !== "string") return;
  if (type === "ads_find_competitors") {
    await db.from("ads_settings").upsert({ brand_id, finding_competitors: false, last_error: `Couldn't find competitors: ${message}` }, { onConflict: "brand_id" });
  }
  if (typeof competitor_id !== "string") return;
  if (type === "ads_look_up_competitor") {
    await db.from("ads_competitors").update({ lookup: "failed", lookup_error: message.slice(0, 500) }).eq("id", competitor_id).eq("brand_id", brand_id);
  }
  if (type === "ads_sync_library") await db.from("ads_library_syncs").insert({ brand_id, competitor_id, result: "error", note: message.slice(0, 500) });
  if (type === "ads_summarize") await db.from("ads_competitor_summaries").upsert({ brand_id, competitor_id, last_error: message.slice(0, 500) }, { onConflict: "competitor_id" });
}
