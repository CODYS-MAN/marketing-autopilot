import Anthropic from "@anthropic-ai/sdk";
import type { JobPayloads } from "@ma/core";
import { anthropicStructuredCall, Copywriter, ModelRefusalError } from "./copywriter";
import { createDb } from "./db";
import { loadEnv } from "./env";
import { handleGenerateCaptions, handleRegenerateVariant, markGenerationFailed, PermanentJobError } from "./generation";
import { HttpIgGraph } from "./ig/graph";
import { runLoop } from "./jobs";
import { log } from "./log";
import { handlePublishVariant } from "./publishing";
import { handleRefreshIgTokens } from "./tokens";

const env = loadEnv();
const db = createDb(env);
const graph = new HttpIgGraph(env.IG_GRAPH_VERSION);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let writer: Copywriter | null = null;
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
  onGiveUp: (job, message) => markGenerationFailed(db, job.type, job.payload as Record<string, unknown>, message),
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
    refresh_ig_tokens: async () => {
      const r = await handleRefreshIgTokens(db, graph);
      log.info("token refresh finished", r);
    },
  },
});
