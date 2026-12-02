"use server";
import { refresh } from "next/cache";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };

/** "Refresh now": ask the worker to read the latest numbers from Instagram. */
export async function refreshStats(): Promise<ActionResult> {
  const { supabase, user } = await requireBrand();
  const { error } = await supabase
    .from("jobs")
    .insert({ owner_id: user.id, type: "sync_post_stats", payload: {}, dedupe_key: "sync_post_stats", max_attempts: 2 });
  // The timer's own sync may already be running: same dedupe key.
  if (error && !error.message.includes("duplicate key")) return { error: error.message };
  refresh();
  return { ok: error ? "Already refreshing." : "Refreshing…" };
}
