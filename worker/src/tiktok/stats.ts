import type { Db } from "../db";
import { log } from "../log";
import { STATS_WINDOW_DAYS } from "../stats";
import type { TikTokApi } from "./api";
import { tiktokAccessToken } from "./tokens";

type Post = { id: string; account_id: string; remote_id: string; kind: string; briefs: { brand_id: string } };

/**
 * TikTok half of sync_post_stats: views, likes, comments and shares of posts published through
 * the tool (Display API /v2/video/query/, up to 20 ids per call), plus each account's followers.
 * TikTok has no reach or saves; those stay empty.
 */
export async function handleSyncTikTokStats(db: Db, api: TikTokApi, now: Date = new Date()): Promise<{ posts: number; saved: number; accounts: number }> {
  const since = new Date(now.getTime() - STATS_WINDOW_DAYS * 86_400_000).toISOString();
  const { data: posts, error } = await db
    .from("variants")
    .select("id, account_id, remote_id, kind, briefs!inner(brand_id)")
    .eq("status", "published")
    .eq("platform", "tiktok")
    .not("remote_id", "is", null)
    .gte("published_at", since)
    .returns<Post[]>();
  if (error) throw new Error(`load TikTok posts: ${error.message}`);
  const { data: accounts, error: accErr } = await db
    .from("accounts")
    .select("id, owner_id, brand_id, handle, token_expires_at, refresh_expires_at")
    .eq("platform", "tiktok")
    .eq("status", "connected");
  if (accErr) throw new Error(`load TikTok accounts: ${accErr.message}`);

  let saved = 0;
  let accountsSaved = 0;
  for (const a of accounts ?? []) {
    try {
      const token = await tiktokAccessToken(db, api, a, now);
      const mine = (posts ?? []).filter((p) => p.account_id === a.id);
      for (let i = 0; i < mine.length; i += 20) {
        const batch = mine.slice(i, i + 20);
        const stats = await api.queryVideos(token, batch.map((p) => p.remote_id));
        const rows = batch
          .map((p) => ({ p, s: stats.find((x) => x.id === p.remote_id) }))
          .filter((x) => x.s)
          .map(({ p, s }) => ({
            brand_id: p.briefs.brand_id,
            variant_id: p.id,
            fetched_at: now.toISOString(),
            views: s!.view_count,
            likes: s!.like_count,
            comments: s!.comment_count,
            shares: s!.share_count,
            reach: null,
            saves: null,
            total_interactions: [s!.like_count, s!.comment_count, s!.share_count].reduce<number>((sum, n) => sum + (n ?? 0), 0),
          }));
        if (rows.length) {
          const { error: insErr } = await db.from("post_stats").insert(rows);
          if (insErr) throw new Error(`save TikTok post stats: ${insErr.message}`);
          saved += rows.length;
        }
      }
      const followers = await api.followerCount(token);
      const { error: aErr } = await db.from("account_stats").insert({ brand_id: a.brand_id, account_id: a.id, fetched_at: now.toISOString(), followers });
      if (aErr) throw new Error(`save TikTok account stats: ${aErr.message}`);
      accountsSaved++;
    } catch (e) {
      log.warn("TikTok stats unavailable", { account: a.handle, error: (e as Error).message });
    }
  }
  return { posts: posts?.length ?? 0, saved, accounts: accountsSaved };
}
