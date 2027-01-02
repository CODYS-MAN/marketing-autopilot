import { type AdQuery, type AudienceIdeas, type FoundAd, type ProviderResult, type TopAdsAnswer, type TopAdsRow, TopWordsSchema } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { handleAdsFindTopAds, markTopAdsJobFailed } from "./top-ads";

/** A real local database, with Claude and Meta replaced by fakes. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const NOW = new Date("2026-12-31T10:00:00Z");
const found = (n: number, o: Partial<FoundAd["ad"]> = {}): FoundAd => ({
  queries: [{ phrases: ["made with AI", "exam"] }],
  ad: {
    external_id: String(n), platform: "meta", page_id: `9${n}`, page_name: `App ${n}`, bodies: [`Message ${n}`], link_titles: [], link_descriptions: [], link_captions: [], format: "video", placements: [], languages: [],
    started_on: "2026-11-01", stops_on: null, active: true, reach_eu: 5000, reach_uk: null, reach_br: null, reach_by_country: { DE: 5000 }, reach_by_age: { "18-24": { men: 5000 * n, women: 0, unknown: 0 } }, targeting: {}, ...o,
  },
});
const pick = (ad: number, o: Partial<TopAdsAnswer["ads"][number]> = {}) => ({ ad, english: "", why: "It runs long", keep: "Opens in bed", change: "Our student", ai: "no" as const, quote: "", ...o });

describe.skipIf(!url || !key)("top ads on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let asked: StructuredRequest<never>[];
  let searches: AdQuery[][];
  let ads: ProviderResult<FoundAd[]>;
  let running: ProviderResult<string[]>;
  let answers: TopAdsAnswer[];
  /** Runs while Meta is being searched. */
  let during: () => Promise<unknown>;
  let deps: Parameters<typeof handleAdsFindTopAds>[0];
  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const row = async (kind = "any") => check(await db.from("ads_top_ads").select("*").eq("brand_id", brandId).eq("audience", 1).eq("kind", kind).maybeSingle()) as TopAdsRow | null;
  const find = (kind: "any" | "ai" = "any", audience = 1) => handleAdsFindTopAds(deps, { brand_id: brandId, audience, kind });
  const connection = async () => check(await db.from("ads_connections").select("status, rate_limited_until").eq("brand_id", brandId).single()) as { status: string; rate_limited_until: string | null };

  beforeAll(async () => {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.auth.admin.createUser({ email: `top-ads-${randomUUID()}@test.local`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
  });
  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  beforeEach(async () => {
    brandId = (check(await db.from("brands").insert({ owner_id: userId, name: "Flashblock", product_facts: "Flashcards that unlock apps" }).select("id").single()) as { id: string }).id;
    const result = { audiences: [{ n: 1, name: "Students", who: "Before exams", age_min: 18, age_max: 24, message: "Learn first" }] } as unknown as AudienceIdeas;
    check(await db.from("ads_audience_ideas").insert({ brand_id: brandId, result }).select("brand_id"));
    check(await db.from("ads_top_ads").insert([{ brand_id: brandId, audience: 1, kind: "any", running: true }, { brand_id: brandId, audience: 1, kind: "ai", running: true }]).select("audience"));
    check(await db.rpc("store_ads_token", { p_brand_id: brandId, p_kind: "meta_ad_library", p_token: "t", p_expires_at: null, p_user_id: userId }));
    asked = [];
    searches = [];
    ads = { ok: true, data: [found(1), found(2)] };
    running = { ok: true, data: ["2"] };
    answers = [{ ads: [pick(1), pick(2)], note: "" }];
    during = async () => {};
    deps = {
      db, model: "m", runsPerDay: 1, sample: null, now: () => NOW,
      claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), (req.schema as unknown) === TopWordsSchema ? { products: ["study app"], topics: ["exam"], abroad: [] } : answers.length > 1 ? answers.shift() : answers[0])) as unknown as StructuredStream,
      library: () => ({ id: "meta_ad_library", platform: "meta", searchVideos: async (q: AdQuery[]) => (searches.push(q), await during(), ads), runningAds: async () => running }),
    } as unknown as typeof deps;
  });

  it("searches for the words Claude chose, and saves the list in the order of the signals", async () => {
    await find();
    expect(asked).toHaveLength(2);
    expect(String(asked[0]!.messages[0]!.content)).toContain("Before exams");
    expect(searches[0]!.every((q) => q.phrases[0] === "study app" && q.from)).toBe(true);
    const r = await row();
    expect(r).toMatchObject({ running: false, last_error: null, result: { audience: "Students", looked: { ads: 2, advertisers: 2 }, words: ["study app"] } });
    expect(r!.result!.ads.map((a) => [a.n, a.message.competitor, a.in_ages, a.message.running])).toEqual([[1, "App 2", 10_000, 1], [2, "App 1", 5000, 0]]);
    // The other search of the same audience is its own.
    expect(await row("ai")).toMatchObject({ running: true, result: null });
  });
  it("still answers when Meta doesn't say what is running", async () => {
    running = { ok: false, reason: "temporary", message: "No answer" };
    await find();
    expect((await row())!.result!.ads).toHaveLength(2);
  });
  it("only calls an ad made with AI if it says so", async () => {
    ads = { ok: true, data: [found(1, { bodies: ["Made with AI characters. Pass your exam."] }), found(2)] };
    answers = [{ ads: [pick(1, { ai: "maybe" }), pick(2, { ai: "says", quote: "Made with AI characters." })], note: "" }];
    await find("ai");
    expect(searches[0]).toContainEqual({ phrases: ["made with AI", "exam"] });
    expect((await row("ai"))!.result!.ads.map((a) => [a.message.competitor, a.ai])).toEqual([["App 1", "says"], ["App 2", "maybe"]]);
  });
  it("doesn't ask Claude about nothing", async () => {
    ads = { ok: true, data: [] };
    await find();
    expect(asked).toHaveLength(1);
    expect((await row())!.result!.ads).toEqual([]);
  });
  it("asks once more when a text claims what nobody can know", async () => {
    answers = [{ ads: [pick(1, { why: "Its CTR is high" })], note: "" }, { ads: [pick(1)], note: "" }];
    await find();
    expect(asked).toHaveLength(3);
    expect((await row())!.result!.ads[0]!.why).toBe("It runs long");
  });
  it("writes nothing back once the audiences were replaced", async () => {
    during = async () => check(await db.from("ads_top_ads").delete().eq("brand_id", brandId).select("audience"));
    await find();
    expect(await row()).toBeNull();
  });
  it("says what to do when Meta refuses, and remembers a pause", async () => {
    ads = { ok: false, reason: "rate_limited", message: "Too many calls", retryAt: new Date(NOW.getTime() + 30 * 60_000) };
    await expect(find()).rejects.toThrow("Try again in 30 minutes");
    expect((await connection()).rate_limited_until).toBeTruthy();
    await expect(find("ai")).rejects.toThrow("Try again in 30 minutes");
    expect(searches).toHaveLength(1);
    check(await db.from("ads_connections").update({ rate_limited_until: null }).eq("brand_id", brandId).select("id"));
    ads = { ok: false, reason: "needs_reauth", message: "Session expired." };
    await expect(find()).rejects.toThrow("log in again");
    expect((await connection()).status).toBe("needs_reauth");
    await expect(find()).rejects.toThrow("Connect Meta");
  });
  it("has a limit of its own, apart from the expensive runs", async () => {
    check(await db.from("ad_plan_runs").insert({ brand_id: brandId, kind: "ideas", created_at: NOW.toISOString() }).select("id"));
    for (let i = 0; i < 3; i++) await find();
    await expect(find()).rejects.toThrow("3 searches for top ads");
    expect(searches).toHaveLength(3);
  });
  it("needs an audience that exists", async () => {
    await expect(find("any", 7)).rejects.toThrow("no longer exists");
    expect(asked).toHaveLength(0);
  });
  it("shows a failure at the right search and keeps the last list", async () => {
    await find();
    await markTopAdsJobFailed(db, "ads_suggest_audiences", { brand_id: brandId, audience: 1, kind: "any" }, "other");
    expect((await row())!.last_error).toBeNull();
    await markTopAdsJobFailed(db, "ads_find_top_ads", { brand_id: brandId, audience: 1, kind: "any" }, "No credit");
    expect(await row()).toMatchObject({ running: false, last_error: "No credit", result: { audience: "Students" } });
    expect(await row("ai")).toMatchObject({ running: true, last_error: null });
  });
});
