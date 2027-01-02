import { type AdQuery, type AudienceIdeas, type FoundAd, type Job, type LooksAnswer, LooksSchema, type ProviderResult, RivalsSchema, type TopAdsAnswer, type TopAdsRow, TopWordsSchema, type VideoFrames } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StructuredRequest, StructuredStream } from "../claude";
import type { Db } from "../db";
import { runOne } from "../jobs";
import { handleAdsFindTopAds, markTopAdsJobFailed } from "./top-ads";

/** A real local database, with Claude and Meta replaced by fakes. */
const url = process.env.TEST_SUPABASE_URL ?? "";
const key = process.env.TEST_SUPABASE_SERVICE_KEY ?? "";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("TEST_SUPABASE_URL must be a local database");

const NOW = new Date("2026-12-31T10:00:00Z");
const found = (n: number, o: Partial<FoundAd["ad"]> = {}): FoundAd => ({
  queries: [{ phrases: ["study app"] }],
  ad: {
    external_id: String(n), platform: "meta", page_id: `9${n}`, page_name: `App ${n}`, bodies: [`Message ${n}`], link_titles: [], link_descriptions: [], link_captions: [], format: "video", placements: [], languages: [],
    started_on: "2026-11-01", stops_on: null, active: true, reach_eu: 5000 * n, reach_uk: null, reach_br: null, reach_by_country: { DE: 5000 * n }, reach_by_age: { "18-24": { men: 5000 * n, women: 0, unknown: 0 } }, targeting: {}, ...o,
  },
});
const pick = (ad: number, o: Partial<TopAdsAnswer["ads"][number]> = {}) => ({ ad, english: "", why: "It runs long", keep: "Opens in bed", change: "Our student", ...o });

describe.skipIf(!url || !key)("top ads on a local database", () => {
  let db: Db;
  let userId: string;
  let brandId: string;
  let asked: StructuredRequest<never>[];
  let searches: AdQuery[][];
  let ads: ProviderResult<FoundAd[]>;
  let running: ProviderResult<string[]>;
  let answers: TopAdsAnswer[];
  /** What the pictures of the videos show, by the name of the advertiser. */
  let made: Record<string, LooksAnswer["ads"][number]["made"]>;
  let videos: ProviderResult<FoundAd[]>;
  let opened: string[][];
  let closed: Set<string>;
  let gone: Set<string>;
  /** How many videos there is time for in one round. */
  let time: number;
  let reported: unknown[];
  let job = 0;
  /** Runs while Meta is being searched. */
  let during: () => Promise<unknown>;
  let deps: Parameters<typeof handleAdsFindTopAds>[0];
  const check = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  };
  const row = async (kind = "any") => check(await db.from("ads_top_ads").select("*").eq("brand_id", brandId).eq("audience", 1).eq("kind", kind).maybeSingle()) as TopAdsRow | null;
  const oneRound = (id: number, kind: "any" | "ai" = "ai", audience = 1) => handleAdsFindTopAds(deps, { brand_id: brandId, audience, kind }, { id, report: async (...r) => void reported.push(r) });
  /** All rounds of a search, as the queue runs them. */
  const find = async (kind: "any" | "ai" = "any", audience = 1) => {
    const id = ++job;
    while ((await oneRound(id, kind, audience))?.type === "reschedule");
  };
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
    made = {};
    videos = { ok: true, data: [] };
    opened = [];
    closed = new Set();
    gone = new Set();
    time = 100;
    reported = [];
    /** Claude looks at the pictures: answers by the headings in front of them. */
    const looks = (req: StructuredRequest<never>): LooksAnswer => ({
      ads: (req.messages[0]!.content as { type: string; text?: string }[]).flatMap((c) => c.text?.match(/^Ad (\d+), by (.+?), \d+ seconds/) ?? []).flatMap((x, i, all) => (i % 3 === 0 ? [{ ad: Number(all[i + 1]), made: made[all[i + 2]!] ?? "no", style: "3D cartoon", signs: "Glossy faces", video: `Video of ${all[i + 2]}` }] : [])),
    });
    const answer = (req: StructuredRequest<never>) => {
      const schema = req.schema as unknown;
      if (schema === TopWordsSchema) return { products: ["study app"] };
      if (schema === RivalsSchema) return { rivals: [1, 2] };
      if (schema === LooksSchema) return looks(req);
      return answers.length > 1 ? answers.shift() : answers[0];
    };
    deps = {
      db, model: "m", runsPerDay: 1, sample: null, now: () => NOW,
      claude: () => (async (req: StructuredRequest<never>) => (asked.push(req), answer(req))) as unknown as StructuredStream,
      library: () => ({ id: "meta_ad_library", platform: "meta", searchVideos: async (q: AdQuery[]) => (searches.push(q), await during(), ads), runningAds: async () => running,
        videosOf: async () => videos,
        videoFrames: async (ids: string[]) => {
          opened.push(ids);
          const frames = new Map(ids.slice(0, time).filter((id) => !closed.has(id) && !gone.has(id)).map((id): [string, VideoFrames] => [id, { seconds: Number(id.slice(-2)), pictures: [Buffer.from("jpeg")] }]));
          return { ok: true, data: { frames, removed: ids.slice(0, time).filter((id) => gone.has(id)), left: ids.slice(time) } };
        },
      }),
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
  describe("ads made with AI", () => {
    // Numbers of ads nobody else uses: looks are kept for all workspaces.
    let first: number;
    const id = (n: number) => String(first + n);
    beforeEach(() => {
      first = Math.floor(Math.random() * 1e12) * 100;
      videos = { ok: true, data: [1, 2, 3].map((n) => found(n, { external_id: id(n), page_name: `Rival ${n}` })) };
      made = { "Rival 1": "ai", "Rival 3": "ai" };
      answers = [{ ads: [pick(1), pick(2)], note: "" }];
    });
    afterEach(async () => {
      check(await db.from("ads_video_looks").delete().in("external_id", [1, 2, 3, 4].map(id)).select("external_id"));
    });
    const list = async () => (await row("ai"))!.result!;

    it("looks at the videos of rivals, and shows those made with AI that most of these people saw", async () => {
      await find("ai");
      expect(opened).toEqual([[id(3), id(2), id(1)]]);
      const r = await list();
      expect(r.ads.map((a) => [a.message.competitor, a.in_ages, a.look?.made, a.look?.video])).toEqual([["Rival 3", 15_000, "ai", "Video of Rival 3"], ["Rival 1", 5000, "ai", "Video of Rival 1"]]);
      expect(r.looked).toEqual({ ads: 3, advertisers: 3, videos: 3, videos_left: 0 });
      const pictures = asked.find((a) => (a.schema as unknown) === LooksSchema)!.messages[0]!.content as { type: string }[];
      expect(pictures.filter((p) => p.type === "image")).toHaveLength(3);
    });
    it("looks at a video only once, whoever asks", async () => {
      await find("ai");
      deps.runsPerDay = 2;
      videos = { ok: true, data: [...(videos.ok ? videos.data : []), found(4, { external_id: id(4), page_name: "Rival 4" })] };
      await find("ai");
      expect(opened).toEqual([[id(3), id(2), id(1)], [id(4)]]);
      expect((await list()).ads).toHaveLength(2);
    });
    describe("with more videos than one round has time for", () => {
      const ad = (n: number) => String(first + 10 + n);
      const many = (n: number) => {
        videos = { ok: true, data: Array.from({ length: n }, (_, i) => found(1, { external_id: ad(i), page_id: `r${i % 10}`, page_name: "Rival 1", bodies: [`Text ${i}`] })) };
      };
      afterEach(async () => {
        check(await db.from("ads_video_looks").delete().in("external_id", Array.from({ length: 83 }, (_, n) => ad(n))).select("external_id"));
      });

      it("looks at 80 in rounds of 20, and says how many the next search would look at", async () => {
        many(83);
        await find("ai");
        expect(opened.map((o) => o.length)).toEqual([20, 20, 20, 20]);
        expect(new Set(opened.flat()).size).toBe(80);
        expect(reported).toEqual([20, 40, 60].map((done) => ["videos", { done, of: 80 }]));
        expect((await list()).looked).toMatchObject({ videos: 80, videos_left: 3 });
        // Asked once for the whole search.
        expect(searches).toHaveLength(1);
        expect(asked.filter((a) => (a.schema as unknown) === RivalsSchema)).toHaveLength(1);
      });
      it("steps back between rounds, and keeps the page waiting", async () => {
        many(30);
        expect(await oneRound(++job)).toEqual({ type: "reschedule", runAt: NOW });
        expect(await row("ai")).toMatchObject({ running: true, result: null });
        expect(await oneRound(job)).toBeUndefined();
        expect(await row("ai")).toMatchObject({ running: false });
      });
      it("lets a job go first that came in while it was looking", async () => {
        many(30);
        deps.now = undefined;
        const add = async (kind: string, o = {}) => check(await db.from("jobs").insert({ owner_id: userId, type: "ads_find_top_ads", payload: { brand_id: brandId, audience: 1, kind }, dedupe_key: `test:${brandId}:${kind}`, max_attempts: 3, ...o }).select("*").single()) as Job;
        // As if claimed, so that the test doesn't touch anything else in the queue.
        const ai = await add("ai", { status: "running", locked_by: "test", attempts: 1 });
        let quick: Job | undefined;
        during = async () => (quick = await add("any"));
        await runOne(db, ai, { workerId: "test", pollMs: 1, handlers: { ads_find_top_ads: (x) => handleAdsFindTopAds(deps, x.payload as never, { id: x.id, report: async () => {} }) } });
        const after = check(await db.from("jobs").delete().in("id", [ai.id, quick!.id]).select("id, status, attempts, run_at")) as Job[];
        const [again, next] = [ai.id, quick!.id].map((id) => after.find((j) => j.id === id)!);
        expect(again).toMatchObject({ status: "queued", attempts: 0 });
        // The queue goes by this time.
        expect(Date.parse(again!.run_at)).toBeGreaterThan(Date.parse(next!.run_at));
      });
      it("goes on with those there was no time for, instead of counting them as seen", async () => {
        many(30);
        time = 8;
        await find("ai");
        expect(opened.map((o) => o.length)).toEqual([20, 20, 14, 6]);
        expect((await list()).looked).toMatchObject({ videos: 30, videos_left: 0 });
      });
      it("gives up looking when nothing opens twice in a row, and shows what it has", async () => {
        many(50);
        await oneRound(++job);
        time = 0;
        await oneRound(job);
        await oneRound(job);
        expect(opened).toHaveLength(3);
        expect((await list()).looked).toMatchObject({ videos: 20, videos_left: 30 });
      });
      it("tries a round again when Claude fails, without searching again", async () => {
        many(30);
        await oneRound(++job);
        const claude = deps.claude;
        deps.claude = () => (async () => { throw new Error("Overloaded"); }) as unknown as StructuredStream;
        await expect(oneRound(job)).rejects.toThrow("Overloaded");
        deps.claude = claude;
        await oneRound(job);
        expect(opened.map((o) => o.length)).toEqual([20, 10, 10]);
        expect(searches).toHaveLength(1);
        expect((await list()).looked).toMatchObject({ videos: 30, videos_left: 0 });
      });
      it("stops when the audiences were replaced, and starts over when somebody asks for the new one", async () => {
        deps.runsPerDay = 2;
        many(60);
        await oneRound(++job);
        check(await db.from("ads_top_ads").delete().eq("brand_id", brandId).select("audience"));
        expect(await oneRound(job)).toBeUndefined();
        expect(opened).toHaveLength(1);

        check(await db.from("ads_top_ads").insert({ brand_id: brandId, audience: 1, kind: "ai", running: true }).select("audience"));
        await oneRound(++job);
        const result = { audiences: [{ n: 1, name: "Parents", who: "At home", age_min: 18, age_max: 24, message: "Calm" }] } as unknown as AudienceIdeas;
        check(await db.from("ads_audience_ideas").update({ result }).eq("brand_id", brandId).select("brand_id"));
        while ((await oneRound(job))?.type === "reschedule");
        expect((await list()).audience).toBe("Parents");
      });
    });
    it("goes on without a video that doesn't open, and looks for it again next time", async () => {
      closed = new Set([id(3)]);
      answers = [{ ads: [pick(1)], note: "" }];
      await find("ai");
      expect((await list()).ads.map((a) => a.message.competitor)).toEqual(["Rival 1"]);
      expect(check(await db.from("ads_video_looks").select("external_id").in("external_id", [1, 2, 3].map(id)))).toHaveLength(2);
    });
    it("remembers an ad that Meta took down, and doesn't ask for it again", async () => {
      gone = new Set([id(3)]);
      deps.runsPerDay = 2;
      answers = [{ ads: [pick(1)], note: "" }];
      await find("ai");
      expect((await list()).ads.map((a) => a.message.competitor)).toEqual(["Rival 1"]);
      expect((await list()).looked).toMatchObject({ videos: 2, videos_left: 0 });
      await find("ai");
      expect(opened).toHaveLength(1);
    });
    it("says so when Meta shows no video at all, instead of claiming there are none", async () => {
      closed = new Set([1, 2, 3].map(id));
      await expect(find("ai")).rejects.toThrow("didn't show any of the videos");
    });
    it("finds nothing if everything is filmed, and doesn't ask for a choice", async () => {
      made = {};
      await find("ai");
      expect((await list()).ads).toEqual([]);
      expect(asked.map((a) => a.schema as unknown)).toEqual([TopWordsSchema, RivalsSchema, LooksSchema]);
    });
    it("passes on that Meta wants a pause", async () => {
      videos = { ok: false, reason: "rate_limited", message: "Too many calls", retryAt: new Date(NOW.getTime() + 30 * 60_000) };
      await expect(find("ai")).rejects.toThrow("Try again in 30 minutes");
    });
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
