import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { WorkerEnv } from "./env";

export type Db = SupabaseClient;

/** Service-role client: bypasses RLS. Server-side only. */
export function createDb(env: WorkerEnv): Db {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function audit(
  db: Db,
  entry: { owner_id: string | null; action: string; entity: string; entity_id?: string; data?: Record<string, unknown> },
) {
  const { error } = await db.from("audit_log").insert({ actor: "worker", data: {}, ...entry });
  if (error) console.error("audit_log insert failed", error.message);
}
