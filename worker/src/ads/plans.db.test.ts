import { type AccountFacts, type AdDraft, type AdDraftObject, type AdIdeasAnswer, type AdPlan, type MetaParams, PlanCampaignsSchema, type PlanCampaignsAnswer, type PlanFindingsAnswer, type PlanScriptsAnswer } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { type MetaAdsApi, MetaAdsError } from "./meta-ads";
import { handleAdsDraftCheck, handleAdsDraftCreate, handleAdsPlanAnalysis, handleAdsPlanIdeas, handleAdsPlanScripts, markPlanJobFailed, type PlanDeps } from "./plans";

/** Like handlers.db.test.ts: a real local database, with Claude, the web and Meta replaced by fakes. No test talks to Meta. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const NOW = new Date("2026-12-29T10:00:00Z");
const campaign = (name: string): PlanCampaignsAnswer["campaigns"][number] => ({
  name, audience: "Students", angle: "A moment", main_message: "Study first", formats: ["screen recording"], evidence: "Runs long", messages: [1], sources: [], why_us: "Locks",
  ad_sets: [{ name: "Evening", idea: "Bed", share: 60 }, { name: "Morning", idea: "Bus", share: 40 }], stop_if: "Under 5 installs", scale_if: "Over 20 installs",
});
const FINDINGS: PlanFindingsAnswer = {
  messages: [{ n: 1, angle: "Moment", offer: "" }], videos: [], patterns: [{ pattern: "A moment", concluded: "Suggests it works", confidence: "high", messages: [1], sources: [] }],
  copied: [], gaps: [], missed: [{ name: "AnkiLock", website: "ankilock.com", reason: "Same idea" }, { name: "Opal", website: "", reason: "Known" }], unchecked: [],
};
const IDEAS: PlanCampaignsAnswer = { summary: "Rivals repeat one moment.", campaigns: [campaign("One"), campaign("Two"), campaign("Three")], first: 1, first_reason: "Best" };
const scene = (from: number, to: number) => ({ from, to, visual: "v", voiceover: "Study first", on_screen: "Study first" });
const h = { visual: "v", voiceover: "One more?", on_screen: "One more?" };
const concept = (kind: "screen_recording" | "ugc" | "ai") => ({ kind, title: "T", idea: "I", hooks: [h, h, h], seconds: 15, scenes: [scene(3, 9), scene(9, 15)], brief: kind === "ugc" ? { who: "w", setting: "s", shots: ["a"], say_freely: "x", avoid: [] } : null, prompts: kind === "ai" ? [{ shot: "A", prompt: "p" }] : [] });
const SCRIPTS: PlanScriptsAnswer = { concepts: [concept("screen_recording"), concept("ugc"), concept("ai")], carousel: { title: "C", slides: [1, 2, 3, 4, 5].map((n) => ({ text: `S${n}`, visual: "v" })) }, copy: { primary_text: "Study first.", headline: "Study first", description: "" } };

const suggested = (kind: "ai" | "ugc", title: string): AdIdeasAnswer["ads"][number] => ({
  kind, title, idea: `About ${title}`, why_us: "Locks", basis: "same", evidence: "Runs long", messages: [1], seconds: 15, scenes: [scene(0, 3), scene(3, 9), scene(9, 15)],
  brief: kind === "ugc" ? { who: "w", setting: "s", shots: ["a"], say_freely: "x", avoid: [] } : null, prompts: kind === "ai" ? [{ shot: "0-3 s", prompt: "p" }] : [], copy: { primary_text: "Study first.", headline: `H ${title}`, description: "" },
});
const LIST: AdIdeasAnswer = { summary: "Rivals repeat one moment.", ads: [suggested("ai", "One"), suggested("ugc", "Two"), suggested("ai", "Three"), suggested("ugc", "Four"), suggested("ai", "Five"), suggested("ugc", "Six")] };

describe.skipIf(!url || !key)("ad plans on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let planId: string;
  let answers: unknown[];
  let asked: StructuredRequest<never>[];
  let deps: PlanDeps;
  let facts: AccountFacts;
  /** What the fake Meta holds, by key. */
  let meta: Map<string, { id: string; what: string; params: MetaParams }>;
  let calls: string[];
  /** Runs before a create call is answered; may throw. */
  let onCreate: (what: string, n: number) => void;

  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const plan = async () => check(await db.from("ad_plans").select("*").eq("id", planId).single()) as AdPlan;
  const draft = async () => check(await db.from("ad_drafts").select("*").eq("plan_id", planId).maybeSingle()) as AdDraft | null;
  const objects = async () => check(await db.from("ad_draft_objects").select("*").eq("plan_id", planId).order("kind").order("position")) as AdDraftObject[];
  const job = () => ({ brand_id: brandId, plan_id: planId });

  const api: MetaAdsApi = {
    facts: async () => facts,
    interests: async () => [],
    validate: async (_a, what, p) => void calls.push(`validate ${what} ${p.status}`),
    create: async (_a, what, params, k) => {
      calls.push(`create ${what}`);
      const old = meta.get(k);
      if (old && JSON.stringify(old.params) !== JSON.stringify(params)) throw new Error("same key, other parameters");
      const made = old ?? { id: String(900 + meta.size), what, params };
      const n = calls.filter((c) => c.startsWith("create")).length;
      try {
        onCreate(what, n);
      } catch (e) {
        // "temporary": it was made, but the answer got lost.
        if (e instanceof MetaAdsError && e.reason === "temporary") meta.set(k, made);
        throw e;
      }
      meta.set(k, made);
      return made.id;
    },
    readCampaign: async (id) => ({ status: [...meta.values()].find((m) => m.id === id)!.params.status, objective: "" }),
    readAdSet: async (id) => {
      const p = [...meta.values()].find((m) => m.id === id)!.params;
      return { status: p.status, campaign_id: String(p.campaign_id), lifetime_budget: Number(p.lifetime_budget) };
    },
  };

  beforeAll(async () => {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.auth.admin.createUser({ email: `plans-${randomUUID()}@test.local`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
  });
  afterAll(async () => {
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  beforeEach(async () => {
    brandId = (check(await db.from("brands").insert({ owner_id: userId, name: "Flashblock", product_facts: "Flashcards that unlock apps", cta: "Get it" }).select("id").single()) as { id: string }).id;
    const c = (check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Opal: Screen Time" }).select("id").single()) as { id: string }).id;
    check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Shale" }).select("id"));
    check(await db.from("ads_library_ads").insert([1, 2].map((n) => ({ brand_id: brandId, competitor_id: c, provider: "meta_ad_library", platform: "meta", external_id: String(n), bodies: ["Five more minutes"], format: "video", started_on: "2026-10-01", active: true, reach_by_country: { GB: 5 } }))).select("id"));
    check(await db.from("ads_library_syncs").insert({ brand_id: brandId, competitor_id: c, result: "partial", ads_found: 2, note: "Too many" }).select("id"));
    planId = (check(await db.from("ad_plans").insert({ brand_id: brandId, created_by: userId, market: "US", audience: "Students", daily_budget: 20, currency: "USD", days: 5, app_store_url: "https://apps.apple.com/us/app/x/id6400000000", ad_account_id: "123456789", running: "analysis" }).select("id").single()) as { id: string }).id;
    answers = [];
    asked = [];
    meta = new Map();
    calls = [];
    onCreate = () => {};
    facts = { id: "123456789", name: "Main", status: 1, currency: "USD", timezone: "UTC", has_payment: true, min_daily_budget: 100, payor: "", beneficiary: "", pages: [{ id: "1", name: "P" }], apps: [{ id: "555", name: "F", store_ids: ["6400000000"], install_tracked: true }] };
    deps = {
      db,
      claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), req.system.startsWith("You are the performance") ? ((req.schema as unknown) === PlanCampaignsSchema ? IDEAS : FINDINGS) : answers.length > 1 ? answers.shift() : answers[0])) as unknown as StructuredStream,
      research: () => async () => ({ text: "Notes about videos", sources: [{ title: "T", url: "https://www.tiktok.com/@opal/video/1" }] }),
      model: "m",
      runsPerDay: 3,
      meta: () => api,
      store: { lookUp: async () => ({ app_id: "6400000000", name: "F", developer: "", url: "", website: null, min_os: "17.0" }), search: async () => [], reviews: async () => [] },
      now: () => NOW,
    };
  });

  const connect = async () => check(await db.rpc("store_ads_token", { p_brand_id: brandId, p_kind: "meta_ads", p_token: "t", p_expires_at: null, p_user_id: userId }));
  /** Analysis, choice and scripts done; the check asked for. */
  const written = async () => {
    await handleAdsPlanAnalysis(deps, job());
    check(await db.from("ad_plans").update({ chosen: 2, running: "scripts" }).eq("id", planId).select("id"));
    answers = [SCRIPTS];
    await handleAdsPlanScripts(deps, job());
    check(await db.from("ad_drafts").insert({ plan_id: planId, brand_id: brandId, start_on: "2027-01-04" }).select("plan_id"));
  };
  /** What approve_ad_draft() does; that function itself is tested in supabase/tests/smoke.sql. */
  const approve = async () => check(await db.from("ad_drafts").update({ status: "approved", approved_hash: (await draft())!.setup_hash, approved_by: userId }).eq("plan_id", planId).select("plan_id"));
  const ready = async () => {
    await connect();
    await written();
    await handleAdsDraftCheck(deps, job());
    await approve();
  };

  it("analyses the ads, stops for a choice, then writes scripts for that campaign", async () => {
    await handleAdsPlanAnalysis(deps, job());
    const p = await plan();
    expect(p).toMatchObject({ running: null, chosen: null, scripts: null, last_error: null });
    expect(p.analysis).toMatchObject({ silent: ["Shale"], read: { competitors: 2, ads: 2, in_market: 0 }, messages: [{ competitor: "Opal", ads: 2, angle: "Moment" }], patterns: [{ confidence: "low" }] });
    expect(p.analysis!.unchecked.join()).toContain("United States");
    // The campaigns are asked for in the same conversation, after the check of the findings.
    expect(asked).toHaveLength(2);
    expect(asked[1]!.messages).toHaveLength(3);
    expect(asked[1]!.messages[2]!.content).toContain("confidence: low");
    const text = asked[0]!.messages[0]!.content as string;
    expect(p.analysis!.unchecked.join()).toContain("Older ads of Opal");
    for (const part of ["Only part of the ads could be read for: Opal", "Five more minutes", "Notes about videos", "100 USD in total"]) expect(text).toContain(part);
    // Rivals it found wait on the Ads page; known ones aren't added again.
    expect(check(await db.from("ads_competitors").select("name, input, status").eq("brand_id", brandId).eq("status", "suggested"))).toEqual([{ name: "AnkiLock", input: "ankilock.com", status: "suggested" }]);

    await expect(handleAdsPlanScripts(deps, job())).rejects.toThrow("Choose a campaign first");
    check(await db.from("ad_plans").update({ chosen: 2 }).eq("id", planId).select("id"));
    answers = [SCRIPTS];
    await handleAdsPlanScripts(deps, job());
    expect((await plan()).scripts).toMatchObject({ campaign: 2, campaign_name: "Two", issues: [] });
  });

  it("sends an answer back once if a check finds faults, and shows what is left", async () => {
    await handleAdsPlanAnalysis(deps, job());
    check(await db.from("ad_plans").update({ chosen: 1 }).eq("id", planId).select("id"));
    asked = [];
    answers = [{ ...SCRIPTS, copy: { ...SCRIPTS.copy, primary_text: "Rated 4.9 stars. Loved by 3 million people." } }, { ...SCRIPTS, copy: { ...SCRIPTS.copy, primary_text: "Rated 4.9 stars" } }];
    await handleAdsPlanScripts(deps, job());
    expect(asked).toHaveLength(2);
    expect(asked[1]!.messages.at(-1)!.content).toContain("4.9 stars");
    expect((await plan()).scripts!.issues).toHaveLength(1);
  });

  it("goes on without the web, and says so", async () => {
    deps.research = () => async () => Promise.reject(new Error("down"));
    await handleAdsPlanAnalysis(deps, job());
    expect((await plan()).analysis!.unchecked.join()).toContain("the search didn't work");
  });

  it("limits the runs of a workspace, but not those of another one", async () => {
    deps.runsPerDay = 1;
    await handleAdsPlanAnalysis(deps, job());
    await expect(handleAdsPlanAnalysis(deps, job())).rejects.toThrow("used its 1 plan runs");
    expect(asked).toHaveLength(2);
    deps.now = () => new Date(NOW.getTime() + 25 * 3_600_000);
    await handleAdsPlanAnalysis(deps, job());
    expect(asked).toHaveLength(4);
  });

  it("never works on a plan of another workspace", async () => {
    const other = (check(await db.from("brands").insert({ owner_id: userId, name: "Other", product_facts: "x" }).select("id").single()) as { id: string }).id;
    await handleAdsPlanAnalysis(deps, { brand_id: other, plan_id: planId });
    expect(asked).toHaveLength(0);
    expect((await plan()).running).toBe("analysis");
  });

  it("blocks the draft without a connection, an account or a registered app", async () => {
    await written();
    await handleAdsDraftCheck(deps, job());
    expect(await draft()).toMatchObject({ status: "blocked", setup: null, checks: [{ key: "connection", state: "missing" }] });
    await connect();
    facts.apps = [];
    check(await db.from("ad_drafts").update({ status: "checking" }).eq("plan_id", planId).select("plan_id"));
    await handleAdsDraftCheck(deps, job());
    const d = (await draft())!;
    expect(d).toMatchObject({ status: "blocked", setup: null });
    expect(d.checks.filter((c) => c.state === "missing").map((c) => c.key)).toEqual(["app", "tracking"]);
    expect(calls).toEqual([]);
  });

  it("creates one paused campaign with its ad sets, and nothing twice", async () => {
    await ready();
    await handleAdsDraftCreate(deps, job());
    expect(calls).toEqual(["validate campaigns PAUSED", "create campaigns", "validate adsets PAUSED", "create adsets", "validate adsets PAUSED", "create adsets"]);
    expect(await draft()).toMatchObject({ status: "created", last_error: null });
    expect((await objects()).map((o) => [o.kind, o.state])).toEqual([["adset", "created"], ["adset", "created"], ["campaign", "created"]]);
    const sent = [...meta.values()];
    expect(sent.every((m) => m.params.status === "PAUSED")).toBe(true);
    expect(sent.slice(1).map((m) => m.params.lifetime_budget)).toEqual([6000, 4000]);
    await handleAdsDraftCreate(deps, job());
    expect(meta.size).toBe(3);
    // It can't be analysed away afterwards.
    await expect(handleAdsPlanAnalysis(deps, job())).rejects.toThrow("already in Meta Ads");
  });

  it("does nothing without an approval, or if the setup isn't the approved one", async () => {
    await connect();
    await written();
    await handleAdsDraftCheck(deps, job());
    await handleAdsDraftCreate(deps, job());
    expect(calls).toEqual([]);
    // The database itself refuses both.
    const update = (row: object) => db.from("ad_drafts").update(row).eq("plan_id", planId).select("plan_id");
    expect((await update({ status: "approved" })).error!.message).toContain("not approved");
    expect((await update({ status: "approved", approved_hash: "x" })).error!.message).toContain("not approved");
    await approve();
    const setup = { ...(await draft())!.setup!, total_budget: 9999 };
    expect((await update({ setup })).error!.message).toContain("not approved");
  });

  it("asks again with the same key when an answer gets lost", async () => {
    await ready();
    onCreate = (_w, n) => {
      if (n === 1 || n === 3) throw new MetaAdsError("temporary", "Meta didn't answer.");
    };
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("didn't answer");
    expect((await objects()).find((o) => o.kind === "campaign")).toMatchObject({ state: "sent", external_id: null });
    // Meta may have it, so the campaign can't be swapped for another one now.
    await markPlanJobFailed(db, "ads_draft_create", job(), "No answer");
    await expect(handleAdsPlanScripts(deps, job())).rejects.toThrow("already in Meta Ads");
    await expect(handleAdsPlanAnalysis(deps, job())).rejects.toThrow("already in Meta Ads");
    await approve();
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("didn't answer");
    await handleAdsDraftCreate(deps, job());
    expect([...meta.values()].map((m) => m.what)).toEqual(["campaigns", "adsets", "adsets"]);
    expect((await draft())!.status).toBe("created");
  });

  it("doesn't risk a second campaign once Meta has forgotten the key", async () => {
    await ready();
    onCreate = () => {
      throw new MetaAdsError("temporary", "Meta didn't answer.");
    };
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("didn't answer");
    onCreate = () => {};
    check(await db.from("ad_draft_objects").update({ sent_at: "2026-12-20T00:00:00Z" }).eq("plan_id", planId).eq("state", "sent").select("id"));
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("isn't clear");
    expect(calls.filter((c) => c.startsWith("create"))).toHaveLength(1);
  });

  it("explains a refusal, and a login that ended", async () => {
    await ready();
    onCreate = () => {
      throw new MetaAdsError("refused", "Your app needs the SDK");
    };
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow('Meta refused the setup: "Your app needs the SDK"');
    await markPlanJobFailed(db, "ads_draft_create", job(), "Meta refused the setup");
    expect(await draft()).toMatchObject({ status: "failed", last_error: "Meta refused the setup" });
    await approve();
    onCreate = () => {
      throw new MetaAdsError("needs_reauth", "expired");
    };
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("didn't allow it");
    expect(check(await db.from("ads_connections").select("status").eq("brand_id", brandId).eq("kind", "meta_ads").single())).toEqual({ status: "needs_reauth" });
  });

  it("raises the alarm if something isn't paused, and refuses a start date that has passed", async () => {
    await ready();
    const read = api.readAdSet;
    api.readAdSet = async (id) => ({ ...(await read(id)), status: "ACTIVE" });
    try {
      await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("Open Ads Manager now");
    } finally {
      api.readAdSet = read;
    }
    deps.now = () => new Date("2027-02-01T00:00:00Z");
    await expect(handleAdsDraftCreate(deps, job())).rejects.toThrow("start date has passed");
  });

  /** A plan of the other kind: only a country and an audience. */
  const suggest = async (audience = "Students") => {
    planId = (check(await db.from("ad_plans").insert({ brand_id: brandId, created_by: userId, kind: "ads", market: "US", audience, running: "ideas" }).select("id").single()) as { id: string }).id;
    answers = [LIST];
  };

  it("suggests ads from a country and an audience alone, and uses a recent analysis again", async () => {
    const a = (check(await db.from("audiences").insert({ brand_id: brandId, name: "Students" }).select("id").single()) as { id: string }).id;
    check(await db.from("pain_points").insert([{ brand_id: brandId, audience_id: a, description: "I lose whole evenings", active: true }, { brand_id: brandId, audience_id: a, description: "Old one", active: false }]).select("id"));
    await suggest();
    await handleAdsPlanIdeas(deps, job());
    // The findings, then the ads: no campaigns in between.
    expect(asked).toHaveLength(2);
    const text = asked[1]!.messages[0]!.content as string;
    expect(text).toContain("I lose whole evenings");
    expect(text).not.toContain("Old one");
    const first = await plan();
    expect(first).toMatchObject({ running: null, last_error: null, picked: null, analysis: { summary: "Rivals repeat one moment.", campaigns: [] } });
    expect(first.ideas!.map((i) => i.n)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(check(await db.from("ad_plan_runs").select("kind").eq("brand_id", brandId).order("id"))).toEqual([{ kind: "analysis" }, { kind: "ideas" }]);

    asked = [];
    await suggest(" students ");
    await handleAdsPlanIdeas(deps, job());
    expect(asked).toHaveLength(1);
    expect(asked[0]!.messages[0]!.content).toContain("Suggested before");
    expect(await plan()).toMatchObject({ analysed_at: first.analysed_at, analysis: { messages: [{ competitor: "Opal" }] } });
  });

  it("reads the ads again for another country, new competitors or openings, an old analysis, or when asked to", async () => {
    deps.runsPerDay = 50;
    await suggest();
    await handleAdsPlanIdeas(deps, job());
    const calls = async (audience: string, extra: { fresh?: boolean } = {}, market = "US") => {
      asked = [];
      await suggest(audience);
      check(await db.from("ad_plans").update({ market }).eq("id", planId).select("id"));
      await handleAdsPlanIdeas(deps, { ...job(), ...extra });
      return asked.length;
    };
    expect(await calls("Students")).toBe(1);
    // The ads are the same, whoever ours are for.
    expect(await calls("Parents")).toBe(1);
    expect(await calls("Students", {}, "GB")).toBe(2);
    expect(await calls("Students", { fresh: true })).toBe(2);
    check(await db.from("ads_competitors").insert({ brand_id: brandId, name: "Untap" }).select("id"));
    expect(await calls("Students")).toBe(2);
    check(await db.from("ads_library_ads").update({ hook: "A phone buzzes" }).eq("brand_id", brandId).eq("external_id", "1").select("id"));
    expect(await calls("Students")).toBe(2);
    expect(await calls("Students")).toBe(1);
    deps.now = () => new Date(NOW.getTime() + 8 * 86_400_000);
    expect(await calls("Students")).toBe(2);
  });

  it("adds variations of one ad behind the others, and keeps the picks", async () => {
    await suggest();
    await handleAdsPlanIdeas(deps, job());
    check(await db.from("ad_plans").update({ picked: [2] }).eq("id", planId).select("id"));
    answers = [{ summary: "", ads: [suggested("ugc", "A"), suggested("ugc", "B"), suggested("ugc", "C")] }];
    await handleAdsPlanIdeas(deps, { ...job(), like: 2 });
    const p = await plan();
    expect(p.ideas!.slice(6).map((i) => [i.n, i.title, i.like])).toEqual([[7, "A", 2], [8, "B", 2], [9, "C", 2]]);
    expect(p).toMatchObject({ picked: [2], analysis: { summary: "Rivals repeat one moment." } });
    await expect(handleAdsPlanIdeas(deps, { ...job(), like: 99 })).rejects.toThrow("no longer exists");
  });

  describe("versions of one ad that was found for an audience", () => {
    const WATCH = "https://www.facebook.com/ads/library/?id=555";
    const message = { n: 1, competitor_id: "page:9", competitor: "BePresent", platform: "meta", text: "You open your phone for one minute and it is midnight", hook: "", ads: 3, running: 1, first_started: "2026-10-01", last_started: "2026-11-01", longest_days: 60, longest_so_far: true, relaunches: 0, reach: 9000, people: {}, countries: ["GB"], formats: { video: 3 }, cta: "", landing_url: "", examples: [{ id: "555", url: WATCH, format: "video", started_on: "2026-10-01", days: 60, has_hook: false }], angle: "", offer: "" };
    const top = { n: 1, message, english: "", site: "", watch: WATCH, in_ages: 8000, why: "It has run for 60 days", keep: "Opens with a late evening", change: "Our student", ai: null, ai_words: "" };
    const start = async (kind: "any" | "ai" = "any", watch = WATCH) => {
      check(await db.from("ads_top_ads").upsert({ brand_id: brandId, audience: 1, kind, result: { audience: "Students", ads: [{ ...top }], looked: { ads: 1, advertisers: 1 }, words: [], note: "" } }).select("audience"));
      planId = (check(await db.from("ad_plans").insert({ brand_id: brandId, created_by: userId, kind: "ads", market: "US", audience: "Students", running: "ideas", top_ad: { audience: 1, kind, watch, advertiser: "BePresent", seen: "She puts the phone in a drawer and smiles at it" } }).select("id").single()) as { id: string }).id;
      answers = [{ summary: "Built on one ad.", ads: [suggested("ai", "A"), suggested(kind === "ai" ? "ai" : "ugc", "B"), suggested("ai", "C")] }];
    };

    it("writes three from that ad and what somebody saw, without reading all ads first", async () => {
      await start();
      await handleAdsPlanIdeas(deps, job());
      expect(asked).toHaveLength(1);
      const text = String(asked[0]!.messages[0]!.content);
      for (const part of ["You open your phone for one minute", "She puts the phone in a drawer", "Opens with a late evening"]) expect(text).toContain(part);
      expect(text).not.toContain("Five more minutes");
      expect(await plan()).toMatchObject({ running: null, last_error: null, ideas: [{ n: 1 }, { n: 2 }, { n: 3 }], analysis: { messages: [{ competitor: "BePresent" }], read: { competitors: 1 } } });
      expect(check(await db.from("ad_plan_runs").select("kind").eq("brand_id", brandId))).toEqual([{ kind: "ideas" }]);
      // Three variations of one of them work as in every list.
      answers = [{ summary: "", ads: [suggested("ugc", "D"), suggested("ugc", "E"), suggested("ugc", "F")] }];
      await handleAdsPlanIdeas(deps, { ...job(), like: 2 });
      expect((await plan()).ideas).toHaveLength(6);
    });
    it("makes AI ads out of an AI ad", async () => {
      await start("ai");
      await handleAdsPlanIdeas(deps, job());
      expect(asked).toHaveLength(1);
      expect((await plan()).ideas!.map((i) => i.kind)).toEqual(["ai", "ai", "ai"]);
    });
    it("is never mistaken for a reading of all ads by an ordinary list", async () => {
      await start();
      check(await db.from("ad_plans").update({ market: "US" }).eq("id", planId).select("id"));
      await handleAdsPlanIdeas(deps, job());
      asked = [];
      await suggest();
      await handleAdsPlanIdeas(deps, job());
      expect(asked).toHaveLength(2);
      expect(await plan()).toMatchObject({ analysis: { messages: [{ competitor: "Opal" }] } });
    });
    it("stops when the ad is gone, before it costs anything", async () => {
      await start("any", "https://www.facebook.com/ads/library/?id=1");
      await expect(handleAdsPlanIdeas(deps, job())).rejects.toThrow("no longer in the list of top ads");
      expect(asked).toHaveLength(0);
    });
  });

  it("keeps the analysis when writing the ads fails, so a second try is cheap", async () => {
    await suggest();
    answers = [];
    deps.claude = ((old) => () => async (req: never) => ((req as StructuredRequest<never>).system.startsWith("You are the creative") ? Promise.reject(new Error("overloaded")) : old()(req)))(deps.claude) as never;
    await expect(handleAdsPlanIdeas(deps, job())).rejects.toThrow("overloaded");
    await markPlanJobFailed(db, "ads_plan_ideas", job(), "overloaded");
    expect(await plan()).toMatchObject({ running: null, last_error: "overloaded", ideas: null, analysis: { messages: [{ competitor: "Opal" }] } });
  });

  it("creates one paused campaign with one ad set from the picked ads", async () => {
    await connect();
    await suggest();
    await handleAdsPlanIdeas(deps, job());
    await expect(handleAdsPlanAnalysis(deps, job())).rejects.toThrow("list of ads");
    check(await db.from("ad_plans").update({ picked: [4, 1], daily_budget: 20, currency: "USD", days: 5, app_store_url: "https://apps.apple.com/us/app/x/id6400000000", ad_account_id: "123456789" }).eq("id", planId).select("id"));
    check(await db.from("ad_drafts").insert({ plan_id: planId, brand_id: brandId, start_on: "2027-01-04" }).select("plan_id"));
    await handleAdsDraftCheck(deps, job());
    expect((await draft())!.setup).toMatchObject({ total_budget: 100, ad_sets: [{ name: "All ads", budget: 100 }], ads: [{ title: "Four" }, { title: "One" }] });
    await approve();
    await handleAdsDraftCreate(deps, job());
    expect(calls).toEqual(["validate campaigns PAUSED", "create campaigns", "validate adsets PAUSED", "create adsets"]);
    expect([...meta.values()].at(-1)!.params).toMatchObject({ status: "PAUSED", lifetime_budget: 10000 });
    await expect(handleAdsPlanIdeas(deps, { ...job(), like: 1 })).rejects.toThrow("already in Meta Ads");
  });

  it("shows a failed run", async () => {
    await markPlanJobFailed(db, "ads_plan_analysis", job(), "No credit");
    expect(await plan()).toMatchObject({ running: null, last_error: "No credit" });
  });
});
