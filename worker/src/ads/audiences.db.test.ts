import { type AudienceIdeasAnswer, type AudienceIdeasRow, InterestsSchema, UsersSchema } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { handleAdsSuggestAudiences, markAudiencesJobFailed } from "./audiences";
import { MetaAdsError } from "./meta-ads";
import type { PlanDeps } from "./plans";

/** A real local database, with Claude replaced by a fake. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const audience = (name: string): AudienceIdeasAnswer["audiences"][number] => ({ name, who: "Students before exams", age_from: "18", age_to: "24", message: "Learn first, then scroll", why_us: "Locks", basis: "same", evidence: "Suggests it", messages: [1], users: [1], interests: ["Medical school", "Anki"], ours: "" });
const ANSWER: AudienceIdeasAnswer = { summary: "Start with students.", speaks_to: [{ competitor: 1, groups: [{ who: "People in bed", messages: [1] }] }], audiences: [audience("One"), audience("Two"), audience("Three")] };

const USERS = { apps: [{ app: 1, findings: [{ kind: "who", what: "Nursing students", reviews: [1, 2], quotes: [{ review: 1, text: "As a nursing student I scroll" }] }] }] };

describe.skipIf(!url || !key)("suggested audiences on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let competitorId: string;
  let asked: StructuredRequest<never>[];
  let deps: PlanDeps;
  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const row = async () => check(await db.from("ads_audience_ideas").select("*").eq("brand_id", brandId).maybeSingle()) as AudienceIdeasRow | null;
  const addAds = async () => check(await db.from("ads_library_ads").insert([1, 2].map((n) => ({
    brand_id: brandId, competitor_id: competitorId, provider: "meta_ad_library", platform: "meta", external_id: String(n), bodies: ["Five more minutes"], format: "video", started_on: "2026-10-01", active: true,
    reach_by_country: { GB: 500 }, reach_by_age: { "18-24": { men: 100, women: 200, unknown: 0 }, "25-34": { men: 50, women: 50, unknown: 100 } }, targeting: { ages: ["18", "65+"], gender: "All" },
  }))).select("id"));

  beforeAll(async () => {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.auth.admin.createUser({ email: `audiences-${randomUUID()}@test.local`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
  });
  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  beforeEach(async () => {
    brandId = (check(await db.from("brands").insert({ owner_id: userId, name: "Flashblock", product_facts: "Flashcards that unlock apps" }).select("id").single()) as { id: string }).id;
    competitorId = (check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Opal: Screen Time" }).select("id").single()) as { id: string }).id;
    check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Shale" }).select("id"));
    const a = check(await db.from("audiences").insert({ brand_id: brandId, name: "Students", description: "At university" }).select("id").single()) as { id: string };
    check(await db.from("pain_points").insert([{ brand_id: brandId, audience_id: a.id, description: "I scroll", active: true }, { brand_id: brandId, audience_id: a.id, description: "Old pain", active: false }]).select("id"));
    check(await db.from("ads_audience_ideas").insert({ brand_id: brandId, running: true }).select("brand_id"));
    asked = [];
    const answerTo = (schema: unknown) => (schema === UsersSchema ? USERS : schema === InterestsSchema ? { audiences: [{ audience: 1, interests: [1] }] } : ANSWER);
    deps = {
      db, claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), answerTo(req.schema))) as unknown as StructuredStream, model: "m", runsPerDay: 2,
      store: { search: async () => [], reviews: async () => [] },
    } as unknown as PlanDeps;
  });

  it("counts ages and choices per competitor in the views", async () => {
    await addAds();
    const reach = check(await db.from("ads_competitor_reach").select("age, men, women, unknown").eq("brand_id", brandId).order("age"));
    expect(reach).toEqual([{ age: "18-24", men: 200, women: 400, unknown: 0 }, { age: "25-34", men: 100, women: 100, unknown: 200 }]);
    expect(check(await db.from("ads_competitor_targeting").select("ages, gender, ads").eq("brand_id", brandId))).toEqual([{ ages: ["18", "65+"], gender: "All", ads: 2 }]);
  });
  it("asks once with what is known, and saves the list", async () => {
    await addAds();
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    expect(asked).toHaveLength(1);
    const text = String(asked[0]!.messages[0]!.content);
    expect(text).toContain("1. Opal: chose ages: 18 and older; chose gender: everyone; reached: 100% aged 18 to 34, 63% women");
    expect(text).toContain("I scroll");
    expect(text).not.toContain("Old pain");
    expect(text).not.toContain("Shale");
    const r = await row();
    expect(r).toMatchObject({ running: false, last_error: null });
    expect(r!.written_at).toBeTruthy();
    expect(r!.result!.audiences[0]).toMatchObject({ age_min: 18, age_max: 24, reached: [{ competitor: "Opal", share: 0.6 }] });
  });
  describe("with reviews and Meta", () => {
    const connect = async () => check(await db.rpc("store_ads_token", { p_brand_id: brandId, p_kind: "meta_ad_library", p_token: "t", p_expires_at: null, p_user_id: userId }));
    beforeEach(async () => {
      await addAds();
      deps.now = () => new Date("2026-12-30T12:00:00Z");
      const app = { app_id: "1497465230", name: "Opal: Screen Time", developer: "", url: "https://apps.apple.com/us/app/id1497465230", website: null };
      deps.store = {
        search: async (name: string) => (name === "Opal" ? [app] : []),
        reviews: async () => ["a", "b"].map((id) => ({ id, country: "us", rating: 5, title: "Good", body: `As a nursing student I scroll far too much (${id})`, date: "2026-11-01" })),
      } as unknown as PlanDeps["store"];
      deps.meta = (() => ({ interests: async (q: string) => (q === "Anki" ? [{ id: "2", name: "New York Yankees", low: 9, high: 11 }] : [{ id: "1", name: q, low: 30, high: 36 }]) })) as unknown as PlanDeps["meta"];
    });
    it("adds who the users are and interests out of Meta's list", async () => {
      await connect();
      await handleAdsSuggestAudiences(deps, { brand_id: brandId });
      expect(asked).toHaveLength(3);
      expect(String(asked[1]!.messages[0]!.content)).toContain("1. Who they are: Nursing students (2 reviews)");
      const r = (await row())!.result!;
      expect(r.users).toMatchObject([{ competitor_id: competitorId, app: "Opal", reviews: 2, traits: [{ n: 1, what: "Nursing students", reviews: 2 }] }]);
      expect(r.audiences.map((a) => [a.users, a.interests])).toEqual([[[1], [{ id: "1", name: "Medical school", low: 30, high: 36 }]], [[1], []], [[1], []]]);
      expect(r.interests_note).toBeNull();
    });
    it("still suggests audiences without the App Store and without Meta", async () => {
      deps.store = { ...deps.store, reviews: async () => { throw new Error("The App Store didn't answer."); } };
      await handleAdsSuggestAudiences(deps, { brand_id: brandId });
      expect((await row())!.result).toMatchObject({ users: [], interests_note: expect.stringContaining("Connect Meta") });
      await connect();
      deps.meta = (() => ({ interests: async () => { throw new MetaAdsError("needs_reauth", "No permission"); } })) as unknown as PlanDeps["meta"];
      await handleAdsSuggestAudiences(deps, { brand_id: brandId });
      const r = await row();
      expect(r!.result!.audiences).toHaveLength(3);
      expect(r!.result!.interests_note).toContain("No permission");
      expect(r!.last_error).toBeNull();
    });
  });
  it("needs ads before it costs anything, and keeps to the daily limit", async () => {
    await expect(handleAdsSuggestAudiences(deps, { brand_id: brandId })).rejects.toThrow("no competitors' ads");
    await addAds();
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    await expect(handleAdsSuggestAudiences(deps, { brand_id: brandId })).rejects.toThrow("2 plan runs");
    expect(asked).toHaveLength(2);
  });
  it("throws away what was found for the old audiences, because their numbers start again", async () => {
    await addAds();
    check(await db.from("ads_top_ads").insert({ brand_id: brandId, audience: 1, kind: "any" }).select("audience"));
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    expect(check(await db.from("ads_top_ads").select("audience").eq("brand_id", brandId))).toEqual([]);
  });
  it("shows a failure and keeps the last list", async () => {
    await addAds();
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    await markAudiencesJobFailed(db, "ads_summarize", { brand_id: brandId }, "other");
    expect((await row())!.last_error).toBeNull();
    await markAudiencesJobFailed(db, "ads_suggest_audiences", { brand_id: brandId }, "No credit");
    expect(await row()).toMatchObject({ running: false, last_error: "No credit", result: { summary: "Start with students." } });
  });
});
