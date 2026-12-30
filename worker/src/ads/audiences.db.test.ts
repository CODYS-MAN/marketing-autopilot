import type { AudienceIdeasAnswer, AudienceIdeasRow } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { handleAdsSuggestAudiences, markAudiencesJobFailed } from "./audiences";
import type { PlanDeps } from "./plans";

/** A real local database, with Claude replaced by a fake. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const audience = (name: string): AudienceIdeasAnswer["audiences"][number] => ({ name, who: "Students before exams", age_from: "18", age_to: "24", message: "Learn first, then scroll", why_us: "Locks", basis: "same", evidence: "Suggests it", messages: [1], ours: "" });
const ANSWER: AudienceIdeasAnswer = { summary: "Start with students.", speaks_to: [{ competitor: 1, groups: [{ who: "People in bed", messages: [1] }] }], audiences: [audience("One"), audience("Two"), audience("Three")] };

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
    deps = { db, claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), ANSWER)) as unknown as StructuredStream, model: "m", runsPerDay: 2 } as unknown as PlanDeps;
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
  it("needs ads before it costs anything, and keeps to the daily limit", async () => {
    await expect(handleAdsSuggestAudiences(deps, { brand_id: brandId })).rejects.toThrow("no competitors' ads");
    await addAds();
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    await handleAdsSuggestAudiences(deps, { brand_id: brandId });
    await expect(handleAdsSuggestAudiences(deps, { brand_id: brandId })).rejects.toThrow("2 plan runs");
    expect(asked).toHaveLength(2);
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
