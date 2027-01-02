import {
  type AdsIdentity, type AudienceIdeasRow, type Brand, checkedTop, type TopAdsRow, TopAdsSchema, topCandidates, topIssues, topQueries, topRequest, topSystem, TopWordsSchema, topWordsRequest, topWordsShown, topWordsSystem,
} from "@ma/core";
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
  const queries = topQueries(job.kind, words, now);
  if (queries.length === 0) throw new Error("Claude gave no words to search for. Try again.");
  const search = await ask(deps, lib, (p) => p.searchVideos(queries));
  if (!search.ok) {
    if (search.reason === "rate_limited") throw wait(search.retryAt, now);
    if (search.reason === "needs_reauth") throw new PermanentJobError(`Meta asks you to log in again: ${search.message} Connect Meta on the Competitors tab.`);
    throw new Error(search.message);
  }

  const [competitors, pages, saved] = await Promise.all([
    db.from("ads_competitors").select("id, name").eq("brand_id", brand.id).eq("status", "confirmed").returns<{ id: string; name: string }[]>().then((r) => must(r, "ads_competitors") ?? []),
    db.from("ads_competitor_identities").select("competitor_id, external_id").eq("brand_id", brand.id).eq("kind", "facebook_page").eq("status", "confirmed").returns<Pick<AdsIdentity, "competitor_id" | "external_id">[]>().then((r) => must(r, "ads_competitor_identities") ?? []),
    loadAds(db, brand.id),
  ]);
  const names = new Set(competitors.map((c) => c.id));
  const input = { kind: job.kind, audience, found: search.data, saved: saved.filter((a) => names.has(a.competitor_id)), competitors, pages: pages.filter((p) => names.has(p.competitor_id)), now };
  const first = topCandidates(input);
  // Which of them still run is worth one more question; without the answer the list is only less sure.
  const running = first.pages.length ? await ask(deps, lib, (p) => p.runningAds(first.pages)) : null;
  const { candidates, looked } = running?.ok ? topCandidates({ ...input, running: { pages: new Set(first.pages), ads: new Set(running.data) } }) : first;

  const saveAs = { kind: job.kind, audience, candidates, looked, words: topWordsShown(job.kind, queries) };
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

/** Called when the job has exhausted its retries. The last list stays. */
export async function markTopAdsJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "ads_find_top_ads" || typeof payload.brand_id !== "string") return;
  await db.from("ads_top_ads").update({ running: false, last_error: message.slice(0, 1000) }).eq("brand_id", payload.brand_id).eq("audience", payload.audience as number).eq("kind", payload.kind as string);
}
