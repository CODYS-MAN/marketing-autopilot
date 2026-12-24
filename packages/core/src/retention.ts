import type { Variant } from "./types";

/** Videos stay in storage this long after their last post went out, in case one is still wanted. */
export const VIDEO_KEEP_DAYS = 14;

type Post = Pick<Variant, "status" | "published_at" | "media">;

/**
 * When a brief's videos are deleted: two weeks after the last post with a video went out. Null while
 * any such post may still need its video (waiting, scheduled, in a TikTok inbox, or failed, since that
 * can be retried), or when none was published.
 */
export function videosDeletedOn(posts: Post[]): Date | null {
  const withVideo = posts.filter((p) => p.media.some((m) => m.kind === "video"));
  if (!withVideo.every((p) => p.status === "published" || p.status === "rejected")) return null;
  const out = withVideo.filter((p) => p.status === "published").map((p) => (p.published_at ? new Date(p.published_at).getTime() : NaN));
  if (out.length === 0 || out.some(Number.isNaN)) return null;
  return new Date(Math.max(...out) + VIDEO_KEEP_DAYS * 86_400_000);
}
