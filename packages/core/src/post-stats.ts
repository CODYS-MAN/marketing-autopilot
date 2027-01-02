import type { PostStats } from "./types";

/** Counts that Instagram also gives with ads. Shares, saves, watch time and skip rate exist only without. */
export const WITH_ADS = { views: "total_views", reach: "total_viewers", likes: "total_likes", comments: "total_comments" } as const satisfies Partial<Record<keyof PostStats, keyof PostStats>>;
type Counted = keyof typeof WITH_ADS;
export const countsAds = (key: string): key is Counted => key in WITH_ADS;

/**
 * Whether an ad added something to a post. Only views decide: Instagram counts people a little differently
 * in its two numbers, so these differ for posts that were never promoted.
 */
export const isPromoted = (s: PostStats): boolean => s.total_views !== null && s.total_views > (s.views ?? 0);

/** The numbers a person sees in Instagram: with ads if the post was promoted. */
export function shownStats(s: PostStats): PostStats {
  if (!isPromoted(s)) return s;
  const shown = { ...s };
  for (const key of Object.keys(WITH_ADS) as Counted[]) shown[key] = s[WITH_ADS[key]] ?? s[key];
  return shown;
}
