import {
  type AdsIdentity, advertisersOf, aiCandidates, type AudienceIdea, type AudienceIdeasRow, type Brand, checkedTop, type FoundAd, lookHeading, LOOKS, looksOf, looksRequest, LooksSchema, looksSystem, type ProviderResult,
  rivalPages, rivalsRequest, RivalsSchema, rivalsSystem, type TopAdsRow, TopAdsSchema, topCandidates, topIssues, type TopPool, topQueries, topRequest, topSystem, TopWordsSchema, topWordsRequest, topWordsShown, topWordsSystem,
  type VideoLook, videosToLook,
} from "@ma/core";
import { imageBlock } from "../claude";
import type { Db } from "../db";
import { PermanentJobError } from "../generation";
import type { HandlerResult, ReportProgress } from "../jobs";
import { log } from "../log";
import { type AdsDeps, ask, openLibrary } from "./handlers";
import { askTwice, countRun, loadAds } from "./plans";

type TopDeps = AdsDeps & { runsPerDay: number };
type TopJob = { brand_id: string; audience: number; kind: TopAdsRow["kind"] };
/** The queued job: its id stays the same from round to round. */
type Round = { id: number; report: ReportProgress };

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

/** What a search has found so far, while it still has videos to look at. */
interface Search {
  audience: AudienceIdea;
  words: string[];
  pool: TopPool;
  /** Videos that count, by the library's id, with the name of who advertises. */
  videos: Map<string, string>;
  looks: Map<string, VideoLook>;
  /** To look at in this search, and how many that were. */
  todo: string[];
  of: number;
  /** Meta didn't show these. */
  closed: Set<string>;
  /** Rounds in a row without a single video. */
  empty: number;
  at: number;
}

/**
 * Searches between two rounds, by job. In memory is enough, because there is one worker: if it restarts, the
 * search begins again, and what it saw so far is in ads_video_looks.
 */
const searches = new Map<number, Search>();
const KEEP_MS = 60 * 60_000;
const LOOKS_PER_ROUND = 20;
const LOOKS_AT_ONCE = 10;
const LOOKS_PAGE = 200;

/**
 * Searches Meta's library for the video ads worth learning from, for one suggested audience. Looking at videos
 * takes minutes, so it happens in rounds: after each one, the jobs that came in since then go first.
 */
export async function handleAdsFindTopAds(deps: TopDeps, job: TopJob, round: Round = { id: 0, report: async () => {} }): Promise<HandlerResult> {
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

  for (const [id, s] of searches) if (now.getTime() - s.at > KEEP_MS) searches.delete(id);
  const before = searches.get(round.id);
  if (before) {
    const row = must(await db.from("ads_top_ads").select("running").eq("brand_id", brand.id).eq("audience", job.audience).eq("kind", job.kind).maybeSingle<{ running: boolean }>(), "ads_top_ads");
    // The audiences were replaced, and nobody has asked for this search again.
    if (!row?.running) return void searches.delete(round.id);
  }
  // New audiences take over the numbers of the old ones.
  const search = before && JSON.stringify(before.audience) === JSON.stringify(audience) ? before : await begin(deps, lib, brand, audience, job.kind, now);
  if (job.kind === "ai") {
    searches.set(round.id, search);
    if (search.todo.length) await lookRound(deps, lib, search, now);
    if (search.todo.length) {
      await round.report("videos", { done: search.of - search.todo.length, of: search.of });
      // The time now, not when the round began: jobs that came in since then go first.
      const runAt = deps.now?.() ?? new Date();
      search.at = runAt.getTime();
      return { type: "reschedule", runAt };
    }
    searches.delete(round.id);
    if (search.videos.size && seen(search) === 0) throw new Error("Meta didn't show any of the videos. Try again later.");
    log.info("rivals' videos", { brand: brand.id, ads: search.videos.size, looks: seen(search), closed: search.closed.size, ai: [...search.looks.values()].filter((l) => l.made === "ai" || l.made === "partly").length });
  }

  const { pool, looks } = search;
  const list = (p: TopPool) => (job.kind === "ai" ? aiCandidates({ ...p, audience, looks }) : topCandidates({ ...p, audience }));
  const first = list(pool);
  // Which of them still run is worth one more question; without the answer the list is only less sure.
  const running = first.pages.length ? await ask(deps, lib, (p) => p.runningAds(first.pages)) : null;
  const { candidates, looked } = running?.ok ? list({ ...pool, running: { pages: new Set(first.pages), ads: new Set(running.data) } }) : first;

  const left = [...search.videos.keys()].filter((id) => !looks.has(id) && !search.closed.has(id)).length;
  const saveAs = { audience, candidates, looked: { ...looked, ...(job.kind === "ai" ? { videos: seen(search), videos_left: left } : {}) }, words: search.words };
  const answer = candidates.length
    ? await askTwice(deps, { model: deps.model, system: topSystem(brand), messages: [{ role: "user", content: topRequest({ kind: job.kind, audience, candidates }) }], schema: TopAdsSchema, effort: "medium", maxTokens: 16_000 }, topIssues)
    : { ads: [], note: "" };
  const result = checkedTop(answer, saveAs);
  // No row, or one that isn't waiting: the audiences were replaced in the meantime.
  must(
    await db.from("ads_top_ads").update({ running: false, result, last_error: null, written_at: now.toISOString() }).eq("brand_id", brand.id).eq("audience", job.audience).eq("kind", job.kind).eq("running", true).select("audience"),
    "ads_top_ads",
  );
  log.info("top ads found", { brand: brand.id, kind: job.kind, ads: looked.ads, candidates: candidates.length, chosen: result.ads.length });
}

/** Videos that could be looked at. */
const seen = (s: Search) => [...s.looks.values()].filter((l) => l.made !== "removed").length;

/** Everything that is asked once per search: the words, the ads, and for ads made with AI also who the rivals are. */
async function begin(deps: TopDeps, lib: Parameters<typeof ask>[1], brand: Brand, audience: AudienceIdea, kind: TopJob["kind"], now: Date): Promise<Search> {
  const { db } = deps;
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
  const search: Search = { audience, words: topWordsShown(queries), pool, videos: new Map(), looks: new Map(), todo: [], of: 0, closed: new Set(), empty: 0, at: now.getTime() };
  if (kind === "any") return search;

  const advertisers = advertisersOf(found, new Set(pool.pages.map((p) => p.external_id)));
  const rivals = advertisers.length
    ? rivalPages(await deps.claude()({ model: deps.model, system: rivalsSystem, messages: [{ role: "user", content: rivalsRequest(brand, audience, advertisers) }], schema: RivalsSchema, effort: "low", maxTokens: 4000 }), advertisers)
    : [];
  search.pool = { ...pool, found: rivals.length ? answerOf(await ask(deps, lib, (p) => p.videosOf(rivals)), now) : [] };
  const pageNames = new Map(search.pool.found.map((f) => [f.ad.external_id, f.ad.page_name]));
  const ourNames = new Map(competitors.map((c) => [c.id, c.name]));
  for (const v of videosToLook({ ...search.pool, audience })) search.videos.set(v.external_id!, ourNames.get(v.competitor_id) ?? pageNames.get(v.external_id!) ?? "");

  const ids = [...search.videos.keys()];
  for (let i = 0; i < ids.length; i += LOOKS_PAGE) {
    const rows = must(await db.from("ads_video_looks").select("external_id, look").in("external_id", ids.slice(i, i + LOOKS_PAGE)).returns<{ external_id: string; look: VideoLook }[]>(), "ads_video_looks");
    for (const r of rows ?? []) search.looks.set(r.external_id, r.look);
  }
  search.todo = ids.filter((id) => !search.looks.has(id)).slice(0, LOOKS);
  search.of = search.todo.length;
  log.info("rivals found", { brand: brand.id, searches: queries.length, advertisers: advertisers.length, rivals: rivals.length, videos: ids.length, todo: search.of });
  return search;
}

/** Opens the next videos and has Claude say what they show. Takes them off the list once that is saved. */
async function lookRound(deps: TopDeps, lib: Parameters<typeof ask>[1], search: Search, now: Date): Promise<void> {
  const ids = search.todo.slice(0, LOOKS_PER_ROUND);
  const { frames, removed, left } = answerOf(await ask(deps, lib, (p) => p.videoFrames(ids)), now);
  // That stays so: without a note, every search would begin with them.
  const gone = removed.map((id): [string, VideoLook] => [id, { made: "removed", style: "", signs: "", video: "", seconds: 0 }]);
  if (gone.length) must(await deps.db.from("ads_video_looks").upsert(gone.map(([external_id, look]) => ({ external_id, look }))).select("external_id"), "ads_video_looks");
  for (const [id, look] of gone) search.looks.set(id, look);
  const opened = ids.flatMap((id) => (frames.has(id) ? [{ id, name: search.videos.get(id) ?? "", ...frames.get(id)! }] : []));
  const batches = Array.from({ length: Math.ceil(opened.length / LOOKS_AT_ONCE) }, (_, i) => opened.slice(i * LOOKS_AT_ONCE, (i + 1) * LOOKS_AT_ONCE));
  const answers = await Promise.allSettled(batches.map(async (ads) => {
    const answer = await deps.claude()({
      model: deps.model, system: looksSystem, schema: LooksSchema, effort: "low", maxTokens: 8000,
      messages: [{ role: "user", content: [
        ...ads.flatMap((a, i) => [{ type: "text" as const, text: lookHeading(i + 1, { name: a.name, seconds: a.seconds, pictures: a.pictures.length }) }, ...a.pictures.map((p) => imageBlock("image/jpeg", Buffer.from(p)))]),
        { type: "text" as const, text: looksRequest },
      ] }],
    });
    const judged = looksOf(answer, ads);
    // At once, so that a search that fails further on doesn't have to look again.
    if (judged.size) must(await deps.db.from("ads_video_looks").upsert([...judged].map(([external_id, look]) => ({ external_id, look }))).select("external_id"), "ads_video_looks");
    for (const [id, look] of judged) search.looks.set(id, look);
  }));
  const failed = answers.find((a) => a.status === "rejected");
  // With nothing to show for this round the job tries it again; otherwise the next search gets to them.
  if (failed && answers.every((a) => a.status === "rejected")) throw failed.reason;
  if (failed) log.warn("some videos weren't judged", { reason: (failed.reason as Error).message });

  const again = new Set(left);
  for (const id of ids) if (!frames.has(id) && !search.looks.has(id) && !again.has(id)) search.closed.add(id);
  search.todo = search.todo.filter((id, i) => i >= ids.length || again.has(id));
  search.empty = frames.size || removed.length ? 0 : search.empty + 1;
  // Meta doesn't show us anything right now.
  if (search.empty >= 2) search.todo = [];
}

/** Called when the job has exhausted its retries. The last list stays. */
export async function markTopAdsJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "ads_find_top_ads" || typeof payload.brand_id !== "string") return;
  await db.from("ads_top_ads").update({ running: false, last_error: message.slice(0, 1000) }).eq("brand_id", payload.brand_id).eq("audience", payload.audience as number).eq("kind", payload.kind as string);
}
