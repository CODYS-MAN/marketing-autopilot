import Anthropic from "@anthropic-ai/sdk";
import type { JobPayloads } from "@ma/core";
import { anthropicStructuredStream, type StructuredStream } from "./claude";
import { anthropicStructuredCall, Copywriter, ModelRefusalError } from "./copywriter";
import { createDb } from "./db";
import { loadEnv } from "./env";
import { handleGenerateCaptions, handleRegenerateVariant, markGenerationFailed, PermanentJobError } from "./generation";
import { HttpIgGraph } from "./ig/graph";
import { runLoop } from "./jobs";
import { log } from "./log";
import { handleBuildTemplate, handleGeneratePlaybookPosts, handleRunPlaybooks, markPlaybookJobFailed, type PlaybookDeps } from "./playbooks/handlers";
import { handlePublishVariant } from "./publishing";
import { ChromeSlideRenderer } from "./render/renderer";
import { handleSyncAccountStats, handleSyncPostStats } from "./stats";
import { handleRefreshIgTokens } from "./tokens";
import { handleUgcDraftOffers, handleUgcMailSync, type UgcDeps } from "./ugc/handlers";
import { realMailClient } from "./ugc/mail";

const env = loadEnv();
const db = createDb(env);
const graph = new HttpIgGraph(env.IG_GRAPH_VERSION);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let writer: Copywriter | null = null;
let structured: StructuredStream | null = null;
const renderer = new ChromeSlideRenderer({ executablePath: env.CHROME_PATH });
const playbookDeps: PlaybookDeps = {
  db,
  claude: () => {
    if (!env.ANTHROPIC_API_KEY) throw new PermanentJobError("ANTHROPIC_API_KEY is not set on the worker");
    structured ??= anthropicStructuredStream(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }));
    return structured;
  },
  models: { master: env.CLAUDE_MASTER_MODEL, localize: env.CLAUDE_LOCALIZE_MODEL },
  renderer,
  refine: env.PLAYBOOK_REFINE === "1",
};
const ugcDeps: UgcDeps = { db, claude: playbookDeps.claude, model: env.CLAUDE_LOCALIZE_MODEL, mail: realMailClient };
function getWriter(): Copywriter {
  if (!env.ANTHROPIC_API_KEY) throw new PermanentJobError("ANTHROPIC_API_KEY is not set on the worker");
  writer ??= new Copywriter(anthropicStructuredCall(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })), {
    master: env.CLAUDE_MASTER_MODEL,
    localize: env.CLAUDE_LOCALIZE_MODEL,
  });
  return writer;
}

const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    log.info(`received ${sig}, finishing current job`);
    controller.abort();
  });
}

await runLoop(db, {
  workerId: env.WORKER_ID,
  pollMs: env.WORKER_POLL_MS,
  signal: controller.signal,
  isPermanent: (e) => e instanceof PermanentJobError || e instanceof ModelRefusalError || e instanceof Anthropic.BadRequestError,
  onGiveUp: async (job, message) => {
    await markGenerationFailed(db, job.type, job.payload as Record<string, unknown>, message);
    await markPlaybookJobFailed(db, job.type, job.payload as Record<string, unknown>, message);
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
        { db, graph, sleep, mediaUrlTtlSeconds: env.MEDIA_URL_TTL_SECONDS, dryRun: env.IG_DRY_RUN === "1" },
        job.payload as JobPayloads["publish_variant"],
        ctx,
      ),
    build_template: (job) => handleBuildTemplate(playbookDeps, job.payload as JobPayloads["build_template"]),
    generate_playbook_posts: (job) => handleGeneratePlaybookPosts(playbookDeps, job.payload as JobPayloads["generate_playbook_posts"]),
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
    sync_post_stats: async () => {
      const r = await handleSyncPostStats(db, graph);
      log.info("post stats synced", { ...r });
      const a = await handleSyncAccountStats(db, graph);
      log.info("account stats synced", { ...a });
    },
  },
});
// Close Chrome only once the current job is done, so a deploy doesn't cut off a render.
await renderer.close();
