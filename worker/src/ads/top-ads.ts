import {
  type AdsIdentity, advertisersOf, aiCandidates, type AudienceIdea, type AudienceIdeasRow, type Brand, checkedTop, type FoundAd, lookHeading, LOOKS, looksOf, looksRequest, LooksSchema, looksSystem, type ProviderResult,
  rivalPages, rivalsRequest, RivalsSchema, rivalsSystem, type TopAdsRow, TopAdsSchema, topCandidates, topIssues, type TopPool, topQueries, topRequest, topSystem, TopWordsSchema, topWordsRequest, topWordsShown, topWordsSystem,
  type VideoLook, videosToLook,
} from "@ma/core";
import { imageBlock } from "../claude";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import { log } from "../log";
import { type AdsDeps, ask, openLibrary } from "./handlers";
import { askTwice, countRun, loadAds } from "./plans";

type TopDeps = AdsDeps & { runsPerDay: number };
type TopJob = { brand_id: string; audience: number; kind: TopAdsRow["kind"] };

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

const minutes = (until: Date, now: Date) => Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
const wait = (until: Date, now: Date) => new PermanentJobError(`Meta wants us to pause. Try again in ${minutes(until, now)} minutes.`);

/** What Meta said, or the error that tells a person what to do. */
function answerOf<T>(r: ProviderResult<T>, now: Date): T {
  if (r.ok) return r.data;
  if (r.reason === "rate_limited") throw wait(r.retryAt, now);
  if (r.reason === "needs_reauth") throw new PermanentJobError(`Meta asks you to log in again: ${r.message} Connect Meta on the Competitors tab.`);
  throw new Error(r.message);
}

/** Searches Meta's library for the video ads worth learning from, for one suggested audience. */
export async function handleAdsFindTopAds(deps: TopDeps, job: TopJob): Promise<void> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  if (job.kind !== "any" && job.kind !== "ai") throw new PermanentJobError("Unknown kind of search.");
  const brand = must(await db.from("brands").select("*").eq("id", job.brand_id).maybeSingle<Brand>(), "brands");
  if (!brand) throw new PermanentJobError("This workspace no longer exists.");
  const ideas = must(await db.from("ads_audience_ideas").select("result").eq("brand_id", brand.id).maybeSingle<Pick<AudienceIdeasRow, "result">>(), "ads_audience_ideas");
  const audience = ideas?.result?.audiences.find((a) => a.n === job.audience);
  if (!audience) throw new PermanentJobError("This audience no longer exists. Reload the page.");
  const lib = await openLibrary(deps, brand.id);
  if (!lib) throw new PermanentJobError("Connect Meta on the Competitors tab first.");
  if ("waitUntil" in lib) throw wait(lib.waitUntil, now);
  await countRun(deps, brand.id, "top_ads");

  const words = await deps.claude()({ model: deps.model, system: topWordsSystem, messages: [{ role: "user", content: topWordsRequest(brand, audience) }], schema: TopWordsSchema, effort: "low", maxTokens: 4000 });
  const queries = topQueries(words, now);
  if (queries.length === 0) throw new Error("Claude gave no words to search for. Try again.");
  const found = answerOf(await ask(deps, lib, (p) => p.searchVideos(queries)), now);

  const [competitors, pages, saved] = await Promise.all([
    db.from("ads_competitors").select("id, name").eq("brand_id", brand.id).eq("status", "confirmed").returns<{ id: string; name: string }[]>().then((r) => must(r, "ads_competitors") ?? []),
    db.from("ads_competitor_identities").select("competitor_id, external_id").eq("brand_id", brand.id).eq("kind", "facebook_page").eq("status", "confirmed").returns<Pick<AdsIdentity, "competitor_id" | "external_id">[]>().then((r) => must(r, "ads_competitor_identities") ?? []),
    loadAds(db, brand.id),
  ]);
  const names = new Set(competitors.map((c) => c.id));
  const pool: TopPool = { found, saved: saved.filter((a) => names.has(a.competitor_id)), competitors, pages: pages.filter((p) => names.has(p.competitor_id)), now };
  const rank = job.kind === "ai" ? await lookedAt(deps, lib, brand, audience, pool) : { pool, list: (p: TopPool) => topCandidates({ ...p, audience }), looked: {} };
  const first = rank.list(rank.pool);
  // Which of them still run is worth one more question; without the answer the list is only less sure.
  const running = first.pages.length ? await ask(deps, lib, (p) => p.runningAds(first.pages)) : null;
  const { candidates, looked } = running?.ok ? rank.list({ ...rank.pool, running: { pages: new Set(first.pages), ads: new Set(running.data) } }) : first;

  const saveAs = { audience, candidates, looked: { ...looked, ...rank.looked }, words: topWordsShown(queries) };
  const answer = candidates.length
    ? await askTwice(deps, { model: deps.model, system: topSystem(brand), messages: [{ role: "user", content: topRequest({ kind: job.kind, audience, candidates }) }], schema: TopAdsSchema, effort: "medium", maxTokens: 16_000 }, topIssues)
    : { ads: [], note: "" };
  const result = checkedTop(answer, saveAs);
  // No row, or one that isn't waiting: the audiences were replaced in the meantime.
  must(
    await db.from("ads_top_ads").update({ running: false, result, last_error: null, written_at: now.toISOString() }).eq("brand_id", brand.id).eq("audience", job.audience).eq("kind", job.kind).eq("running", true).select("audience"),
    "ads_top_ads",
  );
  log.info("top ads found", { brand: brand.id, kind: job.kind, searches: queries.length, ads: looked.ads, candidates: candidates.length, chosen: result.ads.length });
}

const LOOKS_AT_ONCE = 10;
const LOOKS_PAGE = 200;

/** Ads made with AI: who the rivals are, all their video ads, and what those with the most people look like. */
async function lookedAt(deps: TopDeps, lib: Parameters<typeof ask>[1], brand: Brand, audience: AudienceIdea, pool: TopPool) {
  const advertisers = advertisersOf(pool.found, new Set(pool.pages.map((p) => p.external_id)));
  const rivals = advertisers.length
    ? rivalPages(await deps.claude()({ model: deps.model, system: rivalsSystem, messages: [{ role: "user", content: rivalsRequest(brand, audience, advertisers) }], schema: RivalsSchema, effort: "low", maxTokens: 4000 }), advertisers)
    : [];
  const found: FoundAd[] = rivals.length ? answerOf(await ask(deps, lib, (p) => p.videosOf(rivals)), pool.now) : [];
  const theirs = { ...pool, found };
  const videos = videosToLook({ ...theirs, audience });

  const looks = new Map<string, VideoLook>();
  const ids = videos.map((v) => v.external_id!);
  for (let i = 0; i < ids.length; i += LOOKS_PAGE) {
    const rows = must(await deps.db.from("ads_video_looks").select("external_id, look").in("external_id", ids.slice(i, i + LOOKS_PAGE)).returns<{ external_id: string; look: VideoLook }[]>(), "ads_video_looks");
    for (const r of rows ?? []) looks.set(r.external_id, r.look);
  }
  const unseen = videos.filter((v) => !looks.has(v.external_id!));
  const fresh = unseen.slice(0, LOOKS);
  if (fresh.length) {
    const frames = answerOf(await ask(deps, lib, (p) => p.videoFrames(fresh.map((v) => v.external_id!))), pool.now);
    if (frames.size === 0 && looks.size === 0) throw new Error("Meta didn't show any of the videos. Try again later.");
    const names = new Map(found.map((f) => [f.ad.external_id, f.ad.page_name]));
    for (const c of pool.competitors) for (const v of fresh) if (v.competitor_id === c.id) names.set(v.external_id!, c.name);
    const opened = fresh.flatMap((v) => (frames.has(v.external_id!) ? [{ id: v.external_id!, name: names.get(v.external_id!) ?? "", ...frames.get(v.external_id!)! }] : []));
    const batches = Array.from({ length: Math.ceil(opened.length / LOOKS_AT_ONCE) }, (_, i) => opened.slice(i * LOOKS_AT_ONCE, (i + 1) * LOOKS_AT_ONCE));
    const answers = await Promise.allSettled(batches.map(async (ads) => {
      const answer = await deps.claude()({
        model: deps.model, system: looksSystem, schema: LooksSchema, effort: "low", maxTokens: 8000,
        messages: [{ role: "user", content: [
          ...ads.flatMap((a, i) => [{ type: "text" as const, text: lookHeading(i + 1, { name: a.name, seconds: a.seconds, pictures: a.pictures.length }) }, ...a.pictures.map((p) => imageBlock("image/jpeg", Buffer.from(p)))]),
          { type: "text" as const, text: looksRequest },
        ] }],
      });
      const seen = looksOf(answer, ads);
      // At once, so that a search that fails further on doesn't have to look again.
      if (seen.size) must(await deps.db.from("ads_video_looks").upsert([...seen].map(([external_id, look]) => ({ external_id, look }))).select("external_id"), "ads_video_looks");
      for (const [id, look] of seen) looks.set(id, look);
    }));
    const failed = answers.find((a) => a.status === "rejected");
    if (failed && looks.size === 0) throw failed.reason;
    if (failed) log.warn("some videos weren't judged", { reason: (failed.reason as Error).message });
  }
  log.info("rivals' videos", { brand: brand.id, advertisers: advertisers.length, rivals: rivals.length, ads: videos.length, looks: looks.size, ai: [...looks.values()].filter((l) => l.made === "ai" || l.made === "partly").length });
  return { pool: theirs, list: (p: TopPool) => aiCandidates({ ...p, audience, looks }), looked: { videos: looks.size, videos_left: unseen.length - fresh.length } };
}

/** Called when the job has exhausted its retries. The last list stays. */
export async function markTopAdsJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "ads_find_top_ads" || typeof payload.brand_id !== "string") return;
  await db.from("ads_top_ads").update({ running: false, last_error: message.slice(0, 1000) }).eq("brand_id", payload.brand_id).eq("audience", payload.audience as number).eq("kind", payload.kind as string);
}
