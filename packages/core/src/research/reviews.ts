import type { StoreReview } from "./app-store";

/** One run reads at most this much, so it stays within a sensible size and price. */
export const MAX_REVIEWS = 400;
export const MAX_REVIEW_CHARS = 100_000;
/** Longer reviews are cut here. */
export const REVIEW_CHARS = 500;
/** "Love it!" says nothing about a problem. */
const MIN_CHARS = 60;
/** The "most helpful" list goes back many years, to other phones and other habits. */
const MAX_AGE_YEARS = 3;

export interface AppReview extends StoreReview {
  app: string;
}

export const reviewText = (r: Pick<StoreReview, "title" | "body">) => [r.title, r.body].filter(Boolean).join(". ").slice(0, REVIEW_CHARS);

/**
 * The reviews worth reading: recent, long enough to say something, longest first, from unhappy and happy people
 * in turn (happy ones describe the problem they had before), and an equal share for every app.
 */
export function pickReviews(apps: { name: string; reviews: StoreReview[] }[], now: Date): AppReview[] {
  const oldest = `${now.getUTCFullYear() - MAX_AGE_YEARS}${now.toISOString().slice(4, 10)}`;
  const queues = apps.map(({ name, reviews }) => {
    const useful = reviews.filter((r) => r.date >= oldest && reviewText(r).length >= MIN_CHARS).sort((a, b) => reviewText(b).length - reviewText(a).length || a.id.localeCompare(b.id));
    const unhappy = useful.filter((r) => r.rating <= 3);
    const happy = useful.filter((r) => r.rating > 3);
    const out: AppReview[] = [];
    for (let i = 0; i < Math.max(unhappy.length, happy.length); i++) for (const r of [unhappy[i], happy[i]]) if (r) out.push({ ...r, app: name });
    return out;
  });
  const picked: AppReview[] = [];
  let chars = 0;
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    for (const q of queues) {
      const r = q[i];
      if (!r) continue;
      chars += reviewText(r).length;
      if (picked.length >= MAX_REVIEWS || chars > MAX_REVIEW_CHARS) return picked;
      picked.push(r);
    }
  }
  return picked;
}
