import { createClient } from "@supabase/supabase-js";
import type { ResearchApp, ResearchSuggestion, StoreApp, StoreReview } from "@ma/core";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { handleResearchPainPoints, markResearchJobFailed, type ResearchDeps } from "./handlers";

/** Like worker/src/ads/handlers.db.test.ts: a real local database, with Claude and the App Store replaced by fakes. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const OPAL: StoreApp = { app_id: "1497465230", name: "Opal: Screen Time Control", developer: "Opal", url: "https://apps.apple.com/us/app/id1497465230", website: "opalapp.com" };
const review = (id: string, body: string, rating = 5): StoreReview => ({ id, country: "us", rating, title: "", body, date: "2026-12-01" });
const EVENING = "I would open Instagram for a second and lose my whole evening to it.";
const LATER = "Every day I told myself I would study later and then I never did it.";

describe.skipIf(!url || !key)("research on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let audienceId: string;
  let found: Record<string, StoreApp[]>;
  let reviews: Record<string, StoreReview[] | Error>;
  let answer: unknown;
  let asked: StructuredRequest<never>[];
  let searched: string[];
  let deps: ResearchDeps;

  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const competitor = async (name: string, o: Record<string, unknown> = {}) => (check(await db.from("ads_competitors").insert({ brand_id: brandId, name, ...o }).select("id").single()) as { id: string }).id;
  const addApp = async (app_id: string, name: string) => check(await db.from("research_apps").insert({ brand_id: brandId, app_id, name, url: `https://apps.apple.com/us/app/id${app_id}` }).select("id"));
  const apps = async () => check(await db.from("research_apps").select("*").eq("brand_id", brandId).order("name")) as ResearchApp[];
  const suggestions = async () => check(await db.from("research_suggestions").select("*").eq("brand_id", brandId)) as ResearchSuggestion[];
  const state = async () => check(await db.from("research_settings").select("*").eq("brand_id", brandId).single());
  const run = () => handleResearchPainPoints(deps, { brand_id: brandId });

  beforeAll(async () => {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.auth.admin.createUser({ email: `research-${randomUUID()}@test.local`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
  });
  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  beforeEach(async () => {
    brandId = (check(await db.from("brands").insert({ owner_id: userId, name: "Flashblock", product_facts: "Flashcards that unlock apps", app_store_url: "https://apps.apple.com/us/app/flashblock/id9999999999" }).select("id").single()) as { id: string }).id;
    audienceId = (check(await db.from("audiences").insert({ brand_id: brandId, name: "Students" }).select("id").single()) as { id: string }).id;
    check(await db.from("research_settings").insert({ brand_id: brandId, running: true }).select("brand_id"));
    found = { Opal: [OPAL] };
    reviews = { [OPAL.app_id]: [review("1", EVENING), review("2", LATER, 2)] };
    answer = { pain_points: [{ pain: "I lose whole evenings to my phone", reviews: [1, 2], quotes: [{ review: 1, text: "I told myself I would study later" }, { review: 2, text: "lose my whole evening" }], ads: [], audience: 1, fit: "Apps stay locked." }] };
    asked = [];
    searched = [];
    deps = {
      db,
      claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), answer)) as unknown as StructuredStream,
      model: "m",
      store: {
        search: async (name) => (searched.push(name), found[name] ?? []),
        reviews: async (id) => {
          const r = reviews[id] ?? [];
          if (r instanceof Error) throw r;
          return r;
        },
      },
      now: () => new Date("2026-12-29T10:00:00Z"),
    };
  });

  it("finds the competitor's app, reads its reviews and saves what they prove", async () => {
    const id = await competitor("Opal: Screen Time Control (Opal OS)");
    await competitor("Ghost");
    await competitor("Suggested only", { status: "suggested" });
    check(await db.from("ads_competitor_summaries").insert({ competitor_id: id, brand_id: brandId, angles: [{ point: "Five more minutes", ad_ids: ["x", "y"] }] }).select("competitor_id"));
    check(await db.from("pain_points").insert({ brand_id: brandId, audience_id: audienceId, description: "I forget what I read" }).select("id"));
    await run();
    expect(searched).toEqual(["Opal", "Ghost"]);
    expect(await apps()).toMatchObject([{ app_id: OPAL.app_id, competitor_id: id, matched_by: "name", reviews_read: 2, status: "active" }]);
    const text = asked[0]!.messages[0]!.content as string;
    for (const part of ["I forget what I read", "Opal: Five more minutes", "Students", EVENING]) expect(text).toContain(part);
    expect(await suggestions()).toMatchObject([{ pain: "I lose whole evenings to my phone", audience_id: audienceId, mentions: 2, status: "new", evidence: [{ kind: "review", app: "Opal", rating: 2 }, { kind: "review", app: "Opal", rating: 5 }] }]);
    expect(await state()).toMatchObject({ running: false, last_error: null, apps_read: 1, reviews_read: 2, found: 1 });

    // Again: the app is known, and what was suggested before isn't saved twice.
    searched = [];
    await run();
    expect(searched).toEqual(["Ghost"]);
    expect(await suggestions()).toHaveLength(1);
    expect(asked[1]!.messages[0]!.content).toContain("I lose whole evenings to my phone");
    expect(await state()).toMatchObject({ found: 0 });
  });

  it("leaves a removed app removed, and never takes our own app for a competitor's", async () => {
    await competitor("Opal");
    await competitor("Flash");
    found.Flash = [{ ...OPAL, app_id: "9999999999", name: "Flash" }];
    await addApp(OPAL.app_id, OPAL.name);
    check(await db.from("research_apps").update({ status: "removed" }).eq("brand_id", brandId).select("id"));
    await expect(run()).rejects.toThrow("None of your competitors was found");
    expect(await apps()).toMatchObject([{ app_id: OPAL.app_id, status: "removed" }]);
    expect(asked).toHaveLength(0);
  });

  it("says so when there are no useful reviews, without asking Claude", async () => {
    await addApp("1234567", "Tiny");
    reviews["1234567"] = [review("1", "Nice")];
    await run();
    expect(asked).toHaveLength(0);
    expect(await state()).toMatchObject({ running: false, found: 0, last_error: expect.stringContaining("no reviews to learn from") });
  });

  it("skips an app Apple won't answer for, and fails when it's all of them", async () => {
    await addApp(OPAL.app_id, OPAL.name);
    await addApp("1234567", "Broken");
    reviews["1234567"] = new Error("The App Store answered 503.");
    await run();
    expect(await suggestions()).toHaveLength(1);
    reviews[OPAL.app_id] = new Error("The App Store answered 503.");
    await expect(run()).rejects.toThrow("503");
    await markResearchJobFailed(db, "research_pain_points", { brand_id: brandId }, "The App Store answered 503.");
    expect(await state()).toMatchObject({ running: false, last_error: "The App Store answered 503." });
  });

  it("needs to know the product", async () => {
    check(await db.from("brands").update({ product_facts: " " }).eq("id", brandId).select("id"));
    await expect(run()).rejects.toThrow("brand kit");
  });
});
