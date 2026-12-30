import { z } from "zod";

const EnvSchema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  /** English master copy. */
  CLAUDE_MASTER_MODEL: z.string().default("claude-opus-5-5"),
  /** Per-locale transcreation (high volume, cheaper). */
  CLAUDE_LOCALIZE_MODEL: z.string().default("claude-sonnet-5-5"),
  IG_GRAPH_VERSION: z.string().default("v27.0"),
  WORKER_ID: z.string().default(`worker-${process.pid}`),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(5000),
  /** Quick jobs (captions, publishing, stats…) run this many at once, next to one slow job. */
  WORKER_FAST_LANES: z.coerce.number().int().min(1).max(8).default(3),
  /** Signed Storage URL lifetime handed to Instagram for media fetches. */
  MEDIA_URL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  /** Minimum minutes between "now" and an auto-assigned slot, so there is time to review. */
  SLOT_LEAD_MINUTES: z.coerce.number().int().nonnegative().default(60),
  SLOT_MIN_GAP_MINUTES: z.coerce.number().int().positive().default(60),
  /** Set to "1" to run the full flow without calling Instagram (logs instead). */
  IG_DRY_RUN: z.enum(["0", "1"]).default("0"),
  /** TikTok app (developers.tiktok.com): Login Kit + Content Posting API. */
  TIKTOK_CLIENT_KEY: z.string().optional(),
  TIKTOK_CLIENT_SECRET: z.string().optional(),
  /** "1" once the TikTok app passed TikTok's audit; until then posts can only be "Only me". */
  TIKTOK_AUDITED: z.enum(["0", "1"]).default("0"),
  /** "1" runs the TikTok flow without calling TikTok (logs instead). */
  TIKTOK_DRY_RUN: z.enum(["0", "1"]).default("0"),
  /** The dashboard's verified media prefix TikTok pulls photos from, e.g. https://app.example.com/m */
  MEDIA_PROXY_BASE_URL: z.string().url().optional(),
  /** Shared with the dashboard: signs the /m/ links. */
  MEDIA_PROXY_SECRET: z.string().optional(),
  /** Chrome/Chromium used to render carousel slides. Default: the installed Google Chrome. */
  CHROME_PATH: z.string().optional(),
  /** ffmpeg, which turns carousels into Reels. */
  FFMPEG_PATH: z.string().default("ffmpeg"),
  /** "0" skips the second template pass (Claude compares its rendered template with the reference). */
  PLAYBOOK_REFINE: z.enum(["0", "1"]).default("1"),
  /** "1" shows made-up competitor ads instead of asking Meta. For trying the Ads page only. */
  ADS_SAMPLE_DATA: z.enum(["0", "1"]).default("0"),
  /** Analyses and script runs of ad plans one workspace may start in 24 hours. All share this Claude key. */
  ADS_PLAN_RUNS_PER_DAY: z.coerce.number().int().min(1).max(100).default(8),
});

export type WorkerEnv = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  // `KEY=` in .env arrives as "", which should mean "not set" (optional keys, defaults).
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new Error(`Invalid worker environment:\n  ${msg}`);
  }
  return parsed.data;
}
