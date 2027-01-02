import { createClient } from "@supabase/supabase-js";
import type { AdLibraryProvider, AdvertiserCandidate, LibraryAd, ProviderResult, LibraryAds } from "@ma/core";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredStream, WebResearch } from "../claude";
import type { Db } from "../db";
import { type AdsDeps, handleAdsFindCompetitors, handleAdsLookUpCompetitor, handleAdsSummarize, handleAdsSyncAll, handleAdsSyncLibrary, markAdsJobFailed } from "./handlers";

/**
 * The ads jobs against a real local database, with Claude and Meta replaced by fakes. Skipped unless
 * TEST_SUPABASE_URL and TEST_SUPABASE_SERVICE_KEY are set (see README), and never run against a
 * database on another machine.
 */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const NOW = new Date("2026-12-26T10:00:00Z");
const ok = <T>(data: T): ProviderResult<T> => ({ ok: true, data });
const ad = (id: string, o: Partial<LibraryAd> = {}): LibraryAd => ({
  external_id: id, platform: "meta", page_id: "11111", page_name: "Opal", bodies: [`Ad ${id}`], link_titles: [], link_descriptions: [], link_captions: [], format: null,
  placements: ["facebook"], languages: ["en"], started_on: "2026-12-01", stops_on: null, active: true, reach_eu: 10, reach_uk: null, reach_br: null, reach_by_country: { DE: 10 }, reach_by_age: {}, targeting: {}, ...o,
});

describe.skipIf(!url || !key)("ads jobs on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let answers: unknown[];
  let notes: { text: string; sources: { title: string; url: string }[] };
  let pages: ProviderResult<AdvertiserCandidate[]>;
  let ads: ProviderResult<LibraryAds>;
  let libraryCalls: string[];
  let now: Date;
  let deps: AdsDeps;

  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const jobs = async (type: string) => check(await db.from("jobs").select("type, payload, run_at, dedupe_key").eq("type", type).eq("status", "queued").eq("payload->>brand_id", brandId)) as { payload: Record<string, unknown>; run_at: string }[];
  const competitor = async (o: Record<string, unknown> = {}) => (check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Opal", input: "Opal", ...o }).select("id").single()) as { id: string }).id;
  const identity = async (competitor_id: string, kind: string, external_id: string, status = "confirmed") => check(await db.from("ads_competitor_identities").insert({ brand_id: brandId, competitor_id, kind, external_id, status }).select("id"));
  const identities = async (competitor_id: string) => check(await db.from("ads_competitor_identities").select("kind, external_id, status").eq("competitor_id", competitor_id).order("kind").order("external_id")) as { kind: string; external_id: string; status: string }[];
  const connect = async () => check(await db.rpc("store_ads_token", { p_brand_id: brandId, p_kind: "meta_ad_library", p_token: "tok", p_expires_at: "2027-02-20T00:00:00Z", p_user_id: userId })) as string;
  const connection = async () => check(await db.from("ads_connections").select("status, last_error, rate_limited_until").eq("brand_id", brandId).single());
  const rows = async (competitor_id: string) => check(await db.from("ads_library_ads").select("external_id, provider, active, format, cta").eq("competitor_id", competitor_id).order("external_id")) as { external_id: string; provider: string; active: boolean; format: string | null; cta: string }[];

  beforeAll(async () => {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.auth.admin.createUser({ email: `ads-${randomUUID()}@test.local`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
  });
  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  beforeEach(async () => {
    if (brandId) check(await db.from("jobs").delete().eq("payload->>brand_id", brandId).select("id"));
    brandId = (check(await db.from("brands").insert({ owner_id: userId, name: "Flashblock", product_facts: "Flashcards that unlock apps" }).select("id").single()) as { id: string }).id;
    answers = [];
    notes = { text: "", sources: [] };
    pages = ok([]);
    ads = ok({ ads: [], incomplete: null });
    libraryCalls = [];
    now = NOW;
    const library: AdLibraryProvider = {
      id: "meta_ad_library",
      platform: "meta",
      findAdvertisers: async (t) => (libraryCalls.push(`find ${t}`), pages),
      listAds: async (ids) => (libraryCalls.push(`list ${ids.join()}`), ads),
      searchVideos: async () => ({ ok: true, data: [] }),
      runningAds: async () => ({ ok: true, data: [] }),
      videosOf: async () => ({ ok: true, data: [] }),
      videoFrames: async () => ({ ok: true, data: { frames: new Map(), removed: [], left: [] } }),
    };
    deps = {
      db,
      claude: () => (async () => {
        if (answers.length === 0) throw new Error("Claude wasn't expected to be asked");
        return answers.shift();
      }) as unknown as StructuredStream,
      research: () => (async () => notes) as WebResearch,
      model: "m",
      summaryModel: "s",
      library: () => library,
      sample: null,
      now: () => now,
    };
  });

  it("saves suggestions, without known ones and without websites the research never saw", async () => {
    await competitor({ name: "Freedom", status: "removed" });
    notes = { text: "Opal (opal.so) blocks apps.", sources: [{ title: "", url: "https://www.quizlet.com/x" }] };
    answers = [{ competitors: [
      { name: "Opal", website: "https://opal.so", reason: "Blocks apps." },
      { name: "Quizlet", website: "quizlet.com", reason: "Flashcards." },
      { name: "Freedom", website: "freedom.to", reason: "Removed before." },
      { name: "Flashblock", website: "", reason: "That's us." },
      { name: "Ghost", website: "made-up.com", reason: "Unseen." },
    ] }];
    await handleAdsFindCompetitors(deps, { brand_id: brandId });
    const saved = check(await db.from("ads_competitors").select("name, input, status, source").eq("brand_id", brandId).eq("status", "suggested").order("name"));
    expect(saved).toEqual([
      { name: "Ghost", input: "", status: "suggested", source: "suggested" },
      { name: "Opal", input: "opal.so", status: "suggested", source: "suggested" },
      { name: "Quizlet", input: "quizlet.com", status: "suggested", source: "suggested" },
    ]);
    expect(check(await db.from("ads_settings").select("finding_competitors, last_error").eq("brand_id", brandId).single())).toEqual({ finding_competitors: false, last_error: null });
  });

  it("matches website and Page, uses the real name, and starts reading ads", async () => {
    await connect();
    const id = await competitor({ name: "Opal So", input: "https://opal.so", lookup: "running" });
    await identity(id, "website", "opal.so");
    answers = [{ candidates: [{ name: "Opal", website: "opal.so", tiktok_name: "@opalapp", evidence: "Its website." }] }];
    pages = ok([{ id: "11111", name: "Opal", ads: 3, domains: ["opal.so"] }, { id: "22222", name: "Opal Gems", ads: 9, domains: [] }]);
    await handleAdsLookUpCompetitor(deps, { brand_id: brandId, competitor_id: id });
    expect(await identities(id)).toEqual([
      { kind: "facebook_page", external_id: "11111", status: "confirmed" },
      { kind: "tiktok_advertiser", external_id: "opalapp", status: "confirmed" },
      { kind: "website", external_id: "opal.so", status: "confirmed" },
    ]);
    expect(libraryCalls).toEqual(["find Opal", "find opal.so"]);
    expect(check(await db.from("ads_competitors").select("name, lookup").eq("id", id).single())).toEqual({ name: "Opal", lookup: "done" });
    expect(await jobs("ads_sync_library")).toHaveLength(1);
  });

  it("asks when several companies or Pages are possible", async () => {
    await connect();
    const id = await competitor();
    notes = { text: "opal.so and opal.com", sources: [] };
    answers = [{ candidates: [{ name: "Opal", website: "opal.so", tiktok_name: "", evidence: "App" }, { name: "Opal Cards", website: "opal.com", tiktok_name: "", evidence: "Cards" }] }];
    pages = ok([{ id: "11111", name: "Opal", ads: 1, domains: [] }]);
    await handleAdsLookUpCompetitor(deps, { brand_id: brandId, competitor_id: id });
    expect((await identities(id)).map((i) => [i.external_id, i.status])).toEqual([["11111", "candidate"], ["opal.com", "candidate"], ["opal.so", "candidate"]]);
    expect(await jobs("ads_sync_library")).toHaveLength(0);
  });

  it("finishes the lookup without Meta, and waits with only the Page when Meta is rate-limited", async () => {
    const id = await competitor({ lookup: "running" });
    answers = [{ candidates: [] }, { candidates: [] }];
    await handleAdsLookUpCompetitor(deps, { brand_id: brandId, competitor_id: id });
    expect(libraryCalls).toEqual([]);

    await connect();
    const retryAt = new Date("2026-12-26T11:00:00Z");
    pages = { ok: false, reason: "rate_limited", retryAt, message: "limit" };
    await handleAdsLookUpCompetitor(deps, { brand_id: brandId, competitor_id: id });
    const [waiting] = await jobs("ads_look_up_competitor");
    expect(waiting!.payload.page_only).toBe(true);
    expect(new Date(waiting!.run_at)).toEqual(retryAt);
    // Claude isn't asked again, and Meta isn't either until the time has come.
    expect(await handleAdsLookUpCompetitor(deps, { brand_id: brandId, competitor_id: id, page_only: true })).toEqual({ type: "reschedule", runAt: retryAt });
    expect(libraryCalls).toEqual(["find Opal"]);
  });

  it("refreshes ads: keeps what people filled in, ends what's gone, tidies other Pages and samples", async () => {
    await connect();
    const id = await competitor();
    await identity(id, "facebook_page", "11111");
    const base = { brand_id: brandId, competitor_id: id, platform: "meta", page_id: "11111", last_seen_at: "2026-12-25T00:00:00Z" };
    check(await db.from("ads_library_ads").insert([
      { ...base, provider: "meta_ad_library", external_id: "a", cta: "Install", format: "video" },
      { ...base, provider: "meta_ad_library", external_id: "gone" },
      { ...base, provider: "meta_ad_library", external_id: "wrong-page", page_id: "99999" },
      { ...base, provider: "sample", external_id: "fake" },
      { ...base, provider: "manual", external_id: "mine", platform: "tiktok", page_id: null },
    ], { defaultToNull: false }).select("id"));
    ads = ok({ ads: [ad("a"), ad("b", { active: false })], incomplete: null });
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    expect(await rows(id)).toEqual([
      { external_id: "a", provider: "meta_ad_library", active: true, format: "video", cta: "Install" },
      { external_id: "b", provider: "meta_ad_library", active: false, format: null, cta: "" },
      { external_id: "gone", provider: "meta_ad_library", active: false, format: null, cta: "" },
      { external_id: "mine", provider: "manual", active: true, format: null, cta: "" },
    ]);
    expect(await jobs("ads_summarize")).toHaveLength(1);

    // An incomplete answer proves nothing about the ads that are missing from it.
    ads = ok({ ads: [ad("b")], incomplete: "Only the first 1000." });
    now = new Date("2026-12-27T10:00:00Z");
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    expect((await rows(id)).filter((r) => r.active).map((r) => r.external_id)).toEqual(["a", "b", "mine"]);
    expect(check(await db.from("ads_library_sync_latest").select("result, ads_found, note").eq("competitor_id", id).single())).toEqual({ result: "partial", ads_found: 1, note: "Only the first 1000." });
  });

  it("waits out a rate limit, keeps old ads, and remembers it for the other competitors", async () => {
    await connect();
    const id = await competitor();
    await identity(id, "facebook_page", "11111");
    ads = ok({ ads: [ad("a")], incomplete: null });
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    now = new Date("2026-12-26T12:00:00Z");
    const retryAt = new Date("2026-12-26T13:00:00Z");
    ads = { ok: false, reason: "rate_limited", retryAt, message: "limit" };
    expect(await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id })).toEqual({ type: "reschedule", runAt: retryAt });
    expect(await rows(id)).toHaveLength(1);
    const latest = check(await db.from("ads_library_sync_latest").select("result, last_ok_at").eq("competitor_id", id).single()) as { result: string; last_ok_at: string };
    expect(latest.result).toBe("rate_limited");
    expect(new Date(latest.last_ok_at)).toEqual(NOW);
    libraryCalls = [];
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    expect(libraryCalls).toEqual([]);
  });

  it("asks for a new login when Meta refuses the token or it has run out", async () => {
    await connect();
    const id = await competitor();
    await identity(id, "facebook_page", "11111");
    ads = { ok: false, reason: "needs_reauth", message: "Confirm your identity" };
    expect(await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id })).toEqual({ type: "done" });
    expect(await connection()).toMatchObject({ status: "needs_reauth", last_error: "Confirm your identity" });
    await connect();
    expect(await connection()).toMatchObject({ status: "connected", last_error: null });
    now = new Date("2027-03-01T00:00:00Z");
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    expect(await connection()).toMatchObject({ status: "needs_reauth", last_error: "The Meta login has expired." });
  });

  it("deletes the ads of a Page that was taken back", async () => {
    const id = await competitor();
    await identity(id, "facebook_page", "11111", "rejected");
    check(await db.from("ads_library_ads").insert({ brand_id: brandId, competitor_id: id, provider: "meta_ad_library", platform: "meta", external_id: "a", page_id: "11111" }).select("id"));
    await handleAdsSyncLibrary(deps, { brand_id: brandId, competitor_id: id });
    expect(await rows(id)).toEqual([]);
  });

  it("never touches a competitor of another brand", async () => {
    const id = await competitor();
    const other = (check(await db.from("brands").insert({ owner_id: userId, name: "Other" }).select("id").single()) as { id: string }).id;
    await handleAdsLookUpCompetitor(deps, { brand_id: other, competitor_id: id });
    await handleAdsSyncLibrary(deps, { brand_id: other, competitor_id: id });
    await handleAdsSummarize(deps, { brand_id: other, competitor_id: id });
    expect(await identities(id)).toEqual([]);
  });

  it("starts the daily refresh a minute apart, only for connected brands", async () => {
    const a = await competitor();
    const b = await competitor({ name: "Quizlet" });
    for (const id of [a, b]) await identity(id, "facebook_page", "11111");
    await handleAdsSyncAll(deps);
    expect(await jobs("ads_sync_library")).toHaveLength(0);
    await connect();
    await handleAdsSyncAll(deps);
    const times = (await jobs("ads_sync_library")).map((j) => Date.parse(j.run_at)).sort();
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(60_000);
  });

  it("describes patterns once per set of ads, and not from a single ad", async () => {
    const id = await competitor();
    const job = { brand_id: brandId, competitor_id: id };
    const add = async (external_id: string) => (check(await db.from("ads_library_ads").insert({ brand_id: brandId, competitor_id: id, provider: "manual", platform: "tiktok", external_id, bodies: [external_id] }).select("id").single()) as { id: string }).id;
    await add("one");
    await handleAdsSummarize(deps, job);
    await add("two");
    answers = [{ angles: [{ point: "Saves time", ads: [1, 2] }, { point: "Invented", ads: [9] }], offers: [] }];
    await handleAdsSummarize(deps, job);
    await handleAdsSummarize(deps, job);
    const s = check(await db.from("ads_competitor_summaries").select("angles, offers, ads_read").eq("competitor_id", id).single()) as { angles: { point: string; ad_ids: string[] }[]; ads_read: number };
    expect(s.ads_read).toBe(2);
    expect(s.angles.map((a) => [a.point, a.ad_ids.length])).toEqual([["Saves time", 2]]);
  });

  it("shows on the page when a job gave up", async () => {
    const id = await competitor({ lookup: "running" });
    const job = { brand_id: brandId, competitor_id: id };
    for (const t of ["ads_find_competitors", "ads_look_up_competitor", "ads_sync_library", "ads_summarize"]) await markAdsJobFailed(db, t, job, "boom");
    expect(check(await db.from("ads_competitors").select("lookup, lookup_error").eq("id", id).single())).toEqual({ lookup: "failed", lookup_error: "boom" });
    expect(check(await db.from("ads_library_sync_latest").select("result, note").eq("competitor_id", id).single())).toEqual({ result: "error", note: "boom" });
    expect(check(await db.from("ads_settings").select("last_error").eq("brand_id", brandId).single())).toEqual({ last_error: "Couldn't find competitors: boom" });
  });
});
