import type { VariantKind } from "@ma/core";
import type { Db } from "./db";
import { classifyGraphError, type IgAccountInsights, type IgStats, type MediaStats } from "./ig/graph";
import { log } from "./log";

/** Posts older than this keep their last reading: their numbers have mostly stopped moving. */
export const STATS_WINDOW_DAYS = 90;

type PublishedPost = { id: string; account_id: string; remote_id: string; kind: VariantKind; briefs: { brand_id: string } };
type StatsRow = MediaStats & { brand_id: string; variant_id: string; fetched_at: string };

export interface SyncResult {
  posts: number;
  saved: number;
  failed: number;
  /** Accounts skipped because they are disconnected or have no token. */
  skippedAccounts: number;
  /** Set when Instagram returned no insights (views, …) for any post, e.g. a missing permission. */
  insightsError?: string;
}

/**
 * sync_post_stats (every 6 hours, and "Refresh now" on the Stats page): reads the numbers of every
 * Instagram post published through the tool in the last 90 days and stores them as a new reading.
 * A post that fails (e.g. deleted on Instagram) is skipped; rate limits and network trouble end the
 * run and let the job retry.
 */
export async function handleSyncPostStats(db: Db, graph: IgStats, now: Date = new Date()): Promise<SyncResult> {
  const since = new Date(now.getTime() - STATS_WINDOW_DAYS * 86_400_000).toISOString();
  const { data: posts, error } = await db
    .from("variants")
    .select("id, account_id, remote_id, kind, briefs!inner(brand_id)")
    .eq("status", "published")
    .eq("platform", "instagram")
    .not("remote_id", "is", null)
    .gte("published_at", since)
    .returns<PublishedPost[]>();
  if (error) throw new Error(`load published posts: ${error.message}`);
  const result: SyncResult = { posts: posts?.length ?? 0, saved: 0, failed: 0, skippedAccounts: 0 };
  if (!posts?.length) return result;

  const byAccount = new Map<string, PublishedPost[]>();
  for (const p of posts) byAccount.set(p.account_id, [...(byAccount.get(p.account_id) ?? []), p]);
  const { data: accounts, error: accErr } = await db.from("accounts").select("id, status").in("id", [...byAccount.keys()]);
  if (accErr) throw new Error(`load accounts: ${accErr.message}`);

  let withInsights = 0;
  for (const [accountId, list] of byAccount) {
    const account = accounts?.find((a) => a.id === accountId);
    if (!account || account.status === "disconnected") {
      result.skippedAccounts++;
      continue;
    }
    const { data: token, error: tokErr } = await db.rpc("get_account_token", { p_account_id: accountId });
    if (tokErr) throw new Error(`read token: ${tokErr.message}`);
    if (!token) {
      result.skippedAccounts++;
      continue;
    }
    const rows: StatsRow[] = [];
    for (const p of list) {
      try {
        const stats = await graph.getMediaStats(p.remote_id, token as string, p.kind);
        if (stats.insightsError) result.insightsError ??= stats.insightsError;
        else withInsights++;
        rows.push({ ...stats, brand_id: p.briefs.brand_id, variant_id: p.id, fetched_at: now.toISOString() });
      } catch (e) {
        const kind = classifyGraphError(e).kind;
        // Save what we have, then let the job retry the rest later.
        if (kind === "rate_limit" || kind === "transient") {
          await save(db, rows, result);
          throw e;
        }
        result.failed++;
        log.warn("post stats unavailable", { variant: p.id, media: p.remote_id, error: (e as Error).message });
      }
    }
    await save(db, rows, result);
  }
  if (withInsights > 0) delete result.insightsError;
  return result;
}

async function save(db: Db, rows: StatsRow[], result: SyncResult) {
  if (!rows.length) return;
  const { error } = await db.from("post_stats").insert(rows.map(({ insightsError: _, ...r }) => r));
  if (error) throw new Error(`save post stats: ${error.message}`);
  result.saved += rows.length;
  rows.length = 0;
}

export interface AccountSyncResult {
  accounts: number;
  saved: number;
  failed: number;
}

/**
 * Second half of sync_post_stats: a new audience reading for every connected Instagram account.
 * An account that fails is logged and keeps its previous reading until the next sync, so it never
 * makes the job repeat the post stats it has already saved.
 */
export async function handleSyncAccountStats(db: Db, graph: IgAccountInsights, now: Date = new Date()): Promise<AccountSyncResult> {
  const { data: accounts, error } = await db
    .from("accounts")
    .select("id, brand_id, handle, remote_user_id")
    .eq("platform", "instagram")
    .eq("status", "connected");
  if (error) throw new Error(`load accounts: ${error.message}`);
  const result: AccountSyncResult = { accounts: accounts?.length ?? 0, saved: 0, failed: 0 };
  for (const a of accounts ?? []) {
    try {
      const { data: token, error: tokErr } = await db.rpc("get_account_token", { p_account_id: a.id });
      if (tokErr) throw new Error(`read token: ${tokErr.message}`);
      if (!token) throw new Error("no token stored");
      const insights = await graph.getAccountInsights(a.remote_user_id as string, token as string, now);
      const { error: insErr } = await db
        .from("account_stats")
        .insert({ brand_id: a.brand_id, account_id: a.id, fetched_at: now.toISOString(), ...insights });
      if (insErr) throw new Error(`save account stats: ${insErr.message}`);
      result.saved++;
    } catch (e) {
      result.failed++;
      log.warn("account stats unavailable", { account: a.handle, error: (e as Error).message });
    }
  }
  return result;
}
