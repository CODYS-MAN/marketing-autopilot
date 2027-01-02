import Anthropic from "@anthropic-ai/sdk";
import { randomBytes } from "node:crypto";
import { AppStore, type JobPayloads } from "@ma/core";
import { type AdsDeps, handleAdsFindCompetitors, handleAdsLookUpCompetitor, handleAdsSummarize, handleAdsSyncAll, handleAdsSyncLibrary, markAdsJobFailed } from "./ads/handlers";
import { HttpMetaAds } from "./ads/meta-ads";
import { MetaAdLibrary } from "./ads/meta-library";
import { handleAdsSuggestAudiences, markAudiencesJobFailed } from "./ads/audiences";
import { handleAdsFindTopAds, markTopAdsJobFailed } from "./ads/top-ads";
import { chromeWatcher, type WatchAds } from "./ads/watch";
import { handleAdsDraftCheck, handleAdsDraftCreate, handleAdsPlanAnalysis, handleAdsPlanIdeas, handleAdsPlanScripts, markPlanJobFailed, type PlanDeps } from "./ads/plans";
import { sampleAdLibrary } from "./ads/sample";
import { handleBlogFindTopics, handleBlogWriteArticle, handleRunBlog, markBlogJobFailed, type BlogDeps } from "./blog/handlers";
import { anthropicStructuredStream, anthropicWebResearch, type StructuredStream, type WebResearch } from "./claude";
import { anthropicStructuredCall, Copywriter, ModelRefusalError } from "./copywriter";
import { deletePublishedVideos } from "./cleanup";
import { createDb } from "./db";
import { loadEnv } from "./env";
import { handleGenerateCaptions, handleRegenerateVariant, markGenerationFailed, PermanentJobError } from "./generation";
import { HttpIgGraph } from "./ig/graph";
import { progressReporter, runLanes } from "./jobs";
import { log } from "./log";
import { handleChangeReelMusic, markMusicChangeFailed } from "./music";
import { handleBuildTemplate, handleGeneratePlaybookPosts, handleRunPlaybooks, markPlaybookJobFailed, type PlaybookDeps } from "./playbooks/handlers";
import { handlePublishVariant } from "./publishing";
import { handleMakeReel, markReelFailed, type ReelDeps } from "./reels";
import { FfmpegReelMaker } from "./render/reel";
import { ChromeSlideRenderer } from "./render/renderer";
import { handleResearchPainPoints, markResearchJobFailed, type ResearchDeps } from "./research/handlers";
import { handleSyncAccountStats, handleSyncPostStats } from "./stats";
import { handleRefreshIgTokens } from "./tokens";
import { httpTikTokApi } from "./tiktok/api";
import { handleSyncTikTokStats } from "./tiktok/stats";
import { handleRefreshTikTokTokens } from "./tiktok/tokens";
import { handleUgcDraftOffers, handleUgcMailSync, type UgcDeps } from "./ugc/handlers";
import { realMailClient } from "./ugc/mail";

const env = loadEnv();
const db = createDb(env);
const graph = new HttpIgGraph(env.IG_GRAPH_VERSION);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const tiktokApi =
  env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET ? httpTikTokApi({ clientKey: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET }) : null;

let anthropic: Anthropic | null = null;
/** One client for every job. More retries than usual: jobs side by side reach Claude's rate limit sooner. */
function claudeClient(): Anthropic {
  if (!env.ANTHROPIC_API_KEY) throw new PermanentJobError("ANTHROPIC_API_KEY is not set on the worker");
  anthropic ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 5 });
  return anthropic;
}

let writer: Copywriter | null = null;
let structured: StructuredStream | null = null;
const renderer = new ChromeSlideRenderer({ executablePath: env.CHROME_PATH });
const playbookDeps: PlaybookDeps = {
  db,
  claude: () => {
    structured ??= anthropicStructuredStream(claudeClient());
    return structured;
  },
  models: { master: env.CLAUDE_MASTER_MODEL, localize: env.CLAUDE_LOCALIZE_MODEL },
  renderer,
  refine: env.PLAYBOOK_REFINE === "1",
};
const ugcDeps: UgcDeps = { db, claude: playbookDeps.claude, model: env.CLAUDE_LOCALIZE_MODEL, mail: realMailClient };
let webResearch: WebResearch | null = null;
const blogDeps: BlogDeps = {
  db,
  claude: playbookDeps.claude,
  research: () => {
    webResearch ??= anthropicWebResearch(claudeClient());
    return webResearch;
  },
  model: env.CLAUDE_MASTER_MODEL,
};
const openAds = chromeWatcher({ executablePath: env.CHROME_PATH });
/** Two browsers at once would need too much memory: the one for slides starts again when it's needed. */
const watchAds: WatchAds = async (token, ids) => {
  await renderer.close();
  return openAds(token, ids);
};
const adsDeps: AdsDeps = {
  db,
  claude: playbookDeps.claude,
  research: blogDeps.research,
  model: env.CLAUDE_MASTER_MODEL,
  summaryModel: env.CLAUDE_LOCALIZE_MODEL,
  library: (token) => new MetaAdLibrary({ token, version: env.IG_GRAPH_VERSION, watch: watchAds }),
  sample: env.ADS_SAMPLE_DATA === "1" ? sampleAdLibrary() : null,
};
const planDeps: PlanDeps = {
  db,
  claude: playbookDeps.claude,
  research: blogDeps.research,
  model: env.CLAUDE_MASTER_MODEL,
  runsPerDay: env.ADS_PLAN_RUNS_PER_DAY,
  meta: (token) => new HttpMetaAds({ token, version: env.IG_GRAPH_VERSION }),
  store: new AppStore(),
};
const researchDeps: ResearchDeps = { db, claude: playbookDeps.claude, model: env.CLAUDE_MASTER_MODEL, store: new AppStore() };
function getWriter(): Copywriter {
  writer ??= new Copywriter(anthropicStructuredCall(claudeClient()), {
    master: env.CLAUDE_MASTER_MODEL,
    localize: env.CLAUDE_LOCALIZE_MODEL,
  });
  return writer;
}
const reelDeps: ReelDeps = {
  db,
  maker: new FfmpegReelMaker(env.FFMPEG_PATH),
  writer: getWriter,
  claude: playbookDeps.claude,
  composerModel: env.CLAUDE_MASTER_MODEL,
  cfg: { slotLeadMinutes: env.SLOT_LEAD_MINUTES, slotMinGapMinutes: env.SLOT_MIN_GAP_MINUTES },
  freeMemory: () => renderer.close(),
};

const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    log.info(`received ${sig}, finishing current jobs`);
    controller.abort();
  });
}

await runLanes(db, {
  // Never the same twice: a restarted worker must not pass for the one whose jobs were cut off.
  workerId: `${env.WORKER_ID}-${randomBytes(3).toString("hex")}`,
  fast: env.WORKER_FAST_LANES,
  pollMs: env.WORKER_POLL_MS,
  signal: controller.signal,
  isPermanent: (e) => e instanceof PermanentJobError || e instanceof ModelRefusalError || e instanceof Anthropic.BadRequestError,
  onGiveUp: async (job, message) => {
    await markGenerationFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markPlaybookJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markReelFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markMusicChangeFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markBlogJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markAdsJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markPlanJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markAudiencesJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markTopAdsJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markResearchJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
  },
  handlers: {
    generate_captions: (job) =>
      handleGenerateCaptions(db, getWriter(), {
        slotLeadMinutes: env.SLOT_LEAD_MINUTES,
        slotMinGapMinutes: env.SLOT_MIN_GAP_MINUTES,
      }, job.payload as JobPayloads["generate_captions"]),
    regenerate_variant: (job) => handleRegenerateVariant(db, getWriter(), job.payload as JobPayloads["regenerate_variant"]),
    publish_variant: (job, ctx) =>
      handlePublishVariant(
        {
          db,
          graph,
          sleep,
          mediaUrlTtlSeconds: env.MEDIA_URL_TTL_SECONDS,
          dryRun: env.IG_DRY_RUN === "1",
          tiktok: {
            api: tiktokApi,
            audited: env.TIKTOK_AUDITED === "1",
            dryRun: env.TIKTOK_DRY_RUN === "1",
            proxyBaseUrl: env.MEDIA_PROXY_BASE_URL,
            proxySecret: env.MEDIA_PROXY_SECRET,
          },
        },
        job.payload as JobPayloads["publish_variant"],
        ctx,
      ),
    build_template: (job) => handleBuildTemplate(playbookDeps, job.payload as JobPayloads["build_template"], progressReporter(db, job)),
    generate_playbook_posts: (job) =>
      handleGeneratePlaybookPosts(playbookDeps, job.payload as JobPayloads["generate_playbook_posts"], progressReporter(db, job)),
    make_reel: (job) => handleMakeReel(reelDeps, job.payload as JobPayloads["make_reel"]),
    change_reel_music: (job) => handleChangeReelMusic(reelDeps, job.payload as JobPayloads["change_reel_music"]),
    run_playbooks: async () => {
      const r = await handleRunPlaybooks(db);
      if (r.started || r.skipped) log.info("playbook runs", r);
    },
    refresh_ig_tokens: async () => {
      const r = await handleRefreshIgTokens(db);
      log.info("token expiry check finished", r);
    },
    ugc_draft_offers: (job) => handleUgcDraftOffers(ugcDeps, job.payload as JobPayloads["ugc_draft_offers"]),
    ugc_mail_sync: () => handleUgcMailSync(ugcDeps),
    blog_find_topics: (job) => handleBlogFindTopics(blogDeps, job.payload as JobPayloads["blog_find_topics"]),
    blog_write_article: (job) => handleBlogWriteArticle(blogDeps, job.payload as JobPayloads["blog_write_article"]),
    run_blog: async () => {
      const r = await handleRunBlog(blogDeps);
      if (r.started || r.skipped) log.info("blog runs", r);
    },
    ads_find_competitors: (job) => handleAdsFindCompetitors(adsDeps, job.payload as JobPayloads["ads_find_competitors"]),
    ads_look_up_competitor: (job) => handleAdsLookUpCompetitor(adsDeps, job.payload as JobPayloads["ads_look_up_competitor"]),
    ads_sync_library: (job) => handleAdsSyncLibrary(adsDeps, job.payload as JobPayloads["ads_sync_library"]),
    ads_sync_all: async () => {
      log.info("ad library refresh", await handleAdsSyncAll(adsDeps));
    },
    ads_summarize: (job) => handleAdsSummarize(adsDeps, job.payload as JobPayloads["ads_summarize"]),
    ads_plan_analysis: (job) => handleAdsPlanAnalysis(planDeps, job.payload as JobPayloads["ads_plan_analysis"]),
    ads_plan_scripts: (job) => handleAdsPlanScripts(planDeps, job.payload as JobPayloads["ads_plan_scripts"]),
    ads_plan_ideas: (job) => handleAdsPlanIdeas(planDeps, job.payload as JobPayloads["ads_plan_ideas"]),
    ads_suggest_audiences: (job) => handleAdsSuggestAudiences(planDeps, job.payload as JobPayloads["ads_suggest_audiences"]),
    ads_find_top_ads: (job) => handleAdsFindTopAds({ ...adsDeps, runsPerDay: env.ADS_PLAN_RUNS_PER_DAY }, job.payload as JobPayloads["ads_find_top_ads"], { id: job.id, report: progressReporter(db, job) }),
    ads_draft_check: (job) => handleAdsDraftCheck(planDeps, job.payload as JobPayloads["ads_draft_check"]),
    ads_draft_create: (job) => handleAdsDraftCreate(planDeps, job.payload as JobPayloads["ads_draft_create"]),
    research_pain_points: (job) => handleResearchPainPoints(researchDeps, job.payload as JobPayloads["research_pain_points"]),
    refresh_tiktok_tokens: async () => {
      if (!tiktokApi) return;
      log.info("TikTok tokens checked", await handleRefreshTikTokTokens(db, tiktokApi));
    },
    // Every 6 hours: tidy up, then collect stats.
    sync_post_stats: async () => {
      try {
        const d = await deletePublishedVideos(db);
        if (d.briefs) log.info("published videos deleted", d);
      } catch (e) {
        log.error("deleting published videos failed", { error: (e as Error).message });
      }
      const r = await handleSyncPostStats(db, graph);
      log.info("post stats synced", { ...r });
      const a = await handleSyncAccountStats(db, graph);
      log.info("account stats synced", { ...a });
      if (tiktokApi) log.info("TikTok stats synced", await handleSyncTikTokStats(db, tiktokApi));
    },
  },
});
// Close Chrome only once the current jobs are done, so a deploy doesn't cut off a render.
await renderer.close();
