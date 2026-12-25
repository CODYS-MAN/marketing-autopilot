import type { Slide } from "./playbook";
import { plainSlideText } from "./playbook";

/**
 * Carousel → Reel: the slides of a carousel turned into a vertical video that pages through them.
 * The worker makes the video (worker/src/render/reel.ts); the timing rules live here.
 */

export const REEL_WIDTH = 1080;
export const REEL_HEIGHT = 1920;
export const REEL_FPS = 30;
/** How long one page turn takes. */
export const REEL_TURN_SECONDS = 0.45;

const MIN_SECONDS = 2.5;
const MAX_SECONDS = 5;
/** For slides whose text we don't have (uploaded carousels). */
const DEFAULT_SECONDS = 3.5;
/** Brisk on purpose: enough for the headline and the gist, since a slow Reel loses people. A finger on the screen pauses it. */
const CHARS_PER_SECOND = 80;

/** How long a slide stays on screen, from the amount of text on it. */
export function slideSeconds(slide: Slide | undefined): number {
  if (!slide) return DEFAULT_SECONDS;
  const chars = slide.fields.reduce((n, f) => n + [...plainSlideText(f.value)].length, 0);
  if (chars === 0) return DEFAULT_SECONDS;
  const s = 1.2 + chars / CHARS_PER_SECOND;
  return Math.round(Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, s)) * 10) / 10;
}

export interface ReelTimeline {
  /** When each page turn starts (one fewer than slides). */
  turns: number[];
  total: number;
}

export function reelTimeline(seconds: number[], turn = REEL_TURN_SECONDS): ReelTimeline {
  const turns: number[] = [];
  let at = 0;
  seconds.forEach((s, i) => {
    at += s;
    if (i < seconds.length - 1) {
      turns.push(Math.round(at * 1000) / 1000);
      at += turn;
    }
  });
  return { turns, total: Math.round(at * 1000) / 1000 };
}

/** How long each slide of a finished Reel stays. Older Reels didn't note it, so it's worked out from the slides. */
export function staysOf(reel: { seconds: number; stays?: number[] }, slides: Slide[] | null, count: number): number[] {
  if (reel.stays?.length) return reel.stays;
  const n = slides?.length || count || 1;
  const guess = Array.from({ length: n }, (_, i) => slideSeconds(slides?.[i]));
  const factor = (reel.seconds - REEL_TURN_SECONDS * (n - 1)) / guess.reduce((a, b) => a + b, 0);
  return factor > 0 ? guess.map((s) => s * factor) : guess;
}

// ---------------------------------------------------------------------------
// Carousel vs Reel
// ---------------------------------------------------------------------------

export interface FormatPost {
  briefId: string;
  accountId: string;
  kind: string;
  views: number | null;
  reach: number | null;
}

export interface FormatSummary {
  posts: number;
  /** Averages per post, over posts Instagram gave numbers for. */
  views: number | null;
  reach: number | null;
}

export interface FormatComparison {
  carousel: FormatSummary;
  reel: FormatSummary;
  /** Only posts that went out on the same account both ways, so the slides are the same. */
  pairs: { count: number; carouselViews: number; reelViews: number; reelWins: number };
}

const average = (xs: (number | null)[]): number | null => {
  const known = xs.filter((x): x is number => x !== null);
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
};

/** How carousels and Reels did against each other. */
export function compareFormats(posts: FormatPost[]): FormatComparison {
  const summary = (kind: string): FormatSummary => {
    const list = posts.filter((p) => p.kind === kind);
    return { posts: list.length, views: average(list.map((p) => p.views)), reach: average(list.map((p) => p.reach)) };
  };
  const carousels = new Map(posts.filter((p) => p.kind === "carousel" && p.views !== null).map((p) => [`${p.briefId}:${p.accountId}`, p.views!]));
  const pairs = posts.flatMap((p) => {
    const other = p.kind === "reel" && p.views !== null ? carousels.get(`${p.briefId}:${p.accountId}`) : undefined;
    return other === undefined ? [] : [{ reel: p.views!, carousel: other }];
  });
  return {
    carousel: summary("carousel"),
    reel: summary("reel"),
    pairs: {
      count: pairs.length,
      carouselViews: average(pairs.map((p) => p.carousel)) ?? 0,
      reelViews: average(pairs.map((p) => p.reel)) ?? 0,
      reelWins: pairs.filter((p) => p.reel > p.carousel).length,
    },
  };
}
