import { z } from "zod";
import type { Variant } from "./types";

/**
 * Music for Reels: tracks the brand uploaded (Brand kit → Music) and has a license for. The worker
 * mixes one into the video (worker/src/render/reel.ts), so it can be heard before approving.
 */

export const MUSIC_MOODS = ["calm", "focus", "upbeat"] as const;
export type MusicMood = (typeof MUSIC_MOODS)[number];
export const MOOD_LABELS: Record<MusicMood, string> = { calm: "Calm", focus: "Focus", upbeat: "Upbeat" };

/** A playbook's choice: one mood, any track, music Claude composes for each Reel (score.ts), or none. */
export const REEL_MOODS = ["any", ...MUSIC_MOODS, "composed", "none"] as const;
export type ReelMood = (typeof REEL_MOODS)[number];

/** File endings we take, with the type they're stored as (browsers disagree on audio types). */
export const MUSIC_TYPES: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };

export interface MusicTrack {
  id: string;
  brand_id: string;
  title: string;
  mood: MusicMood;
  /** In the brand-kit bucket. */
  storage_path: string;
  seconds: number;
  /** Where in the track a Reel starts, to skip a slow intro. */
  start_at: number;
  /** Where the track and its license come from. */
  license: string;
  last_used_at: string | null;
  created_at: string;
}

export const MusicDetailsSchema = z.object({
  title: z.string().trim().min(1, "Name the track").max(120),
  mood: z.enum(MUSIC_MOODS),
  start_at: z.coerce.number("Start must be a number of seconds").min(0, "Start can't be negative"),
  license: z.string().trim().min(1, "Say where the track and its license come from").max(500),
});

/** The next track for a Reel: of the ones that fit, the one used longest ago (never used comes first). */
export function pickTrack<T extends Pick<MusicTrack, "mood" | "last_used_at" | "created_at">>(tracks: T[], mood: ReelMood): T | null {
  if (mood === "none") return null;
  const time = (s: string | null) => (s ? Date.parse(s) : 0);
  return (
    tracks
      // "composed" gets here when composing failed: any track is better than none.
      .filter((t) => mood === "any" || mood === "composed" || t.mood === mood)
      .sort((a, b) => time(a.last_used_at) - time(b.last_used_at) || time(a.created_at) - time(b.created_at))[0] ?? null
  );
}

/** Posts that still wait for a decision can get other music; approved ones keep what was approved. */
export const MUSIC_CHANGEABLE: readonly Variant["status"][] = ["pending_review", "failed", "rejected"];

export function canChangeMusic(v: Pick<Variant, "kind" | "status" | "remote_container_id">): boolean {
  return v.kind === "reel" && MUSIC_CHANGEABLE.includes(v.status) && !v.remote_container_id;
}
