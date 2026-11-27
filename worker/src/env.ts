import { z } from "zod";

const EnvSchema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  /** English master copy. */
  CLAUDE_MASTER_MODEL: z.string().default("claude-opus-5-5"),
  /** Per-locale transcreation (high volume, cheaper). */
  CLAUDE_LOCALIZE_MODEL: z.string().default("claude-sonnet-5-5"),
  IG_GRAPH_VERSION: z.string().default("v24.0"),
  WORKER_ID: z.string().default(`worker-${process.pid}`),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(5000),
  /** Signed Storage URL lifetime handed to Instagram for media fetches. */
  MEDIA_URL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  /** Minimum minutes between "now" and an auto-assigned slot, so there is time to review. */
  SLOT_LEAD_MINUTES: z.coerce.number().int().nonnegative().default(60),
  SLOT_MIN_GAP_MINUTES: z.coerce.number().int().positive().default(60),
  /** Set to "1" to run the full flow without calling Instagram (logs instead). */
  IG_DRY_RUN: z.enum(["0", "1"]).default("0"),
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
