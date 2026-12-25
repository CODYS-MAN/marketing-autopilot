import { z } from "zod";
import { REEL_TURN_SECONDS, reelTimeline } from "./reel";

/**
 * Music Claude composes for a Reel. Claude writes notes, never code: one section per slide, each a
 * whole number of beats, so the music changes when the page does. The worker checks the score and
 * plays it (worker/src/render/synth.ts).
 */

const midi = (name: string): number | null => {
  const m = /^([A-G])(#|b)?([0-8])$/.exec(name);
  if (!m) return null;
  const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]!]!;
  return 12 * (Number(m[3]) + 1) + step + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
};

/** Instruments with a pitch, and the range (MIDI) they sound good in. */
export const PITCHED = {
  electric_piano: [40, 88],
  plucked_strings: [45, 88],
  pizzicato: [38, 84],
  music_box: [60, 96],
  bell: [55, 91],
  clarinet: [50, 84],
  string_pad: [36, 84],
  bass: [28, 55],
} as const satisfies Record<string, readonly [number, number]>;
export type PitchedInstrument = keyof typeof PITCHED;
export const DRUMS = ["kick", "snare", "hat", "shaker"] as const;
export type Drum = (typeof DRUMS)[number];
export type Instrument = PitchedInstrument | Drum;
const INSTRUMENTS: Instrument[] = [...(Object.keys(PITCHED) as PitchedInstrument[]), ...DRUMS];
const isDrum = (i: Instrument): i is Drum => (DRUMS as readonly string[]).includes(i);

export const ScoreSchema = z.object({
  title: z.string().describe("Two or three words, e.g. 'Quiet Morning'. Not the title or artist of an existing song."),
  idea: z.string().describe("One sentence: the feeling, and how it follows the slides"),
  key: z.string().describe("e.g. 'D minor'"),
  bpm: z.number().describe("One of the offered tempos"),
  swing: z.number().describe("0 = straight eighths, 1 = full triplet swing"),
  sections: z
    .array(
      z.object({
        parts: z.array(
          z.object({
            instrument: z.enum(INSTRUMENTS),
            volume: z.enum(["soft", "medium", "loud"]),
            notes: z.string().describe("Comma-separated. Pitched: '<beat> <pitches joined by +> <length in beats>', e.g. '0 D3+A3+F4 2, 2.5 E4 0.5'. Drums: only beats, e.g. '0, 2, 2.5'."),
          }),
        ),
      }),
    )
    .describe("One per slide, in order"),
});
export type Score = z.infer<typeof ScoreSchema>;

export interface ScoreNote {
  instrument: Instrument;
  /** Null for drums. */
  pitch: number | null;
  /** Beats from the start of the section. */
  beat: number;
  beats: number;
  volume: "soft" | "medium" | "loud";
  /** Place in a chord, lowest first, and its size. */
  voice: [number, number];
}

const MAX_NOTES = 1200;
const EVENT = /^(\d{0,2}(?:\.\d{1,4})?)(?:\s+([A-G][#b0-8A-G+]*)\s+(\d{0,2}(?:\.\d{1,4})?))?$/;

/** The notes of every section, and what is wrong with the score. */
export function readScore(score: Score, plan: BeatPlan): { sections: ScoreNote[][]; issues: string[] } {
  const issues: string[] = [];
  if (score.sections.length !== plan.beats.length) issues.push(`Write exactly ${plan.beats.length} sections, one per slide; there are ${score.sections.length}.`);
  if (!(score.swing >= 0 && score.swing <= 1)) issues.push("swing must be between 0 and 1.");
  let total = 0;
  const sections = score.sections.slice(0, plan.beats.length).map((s, i) => {
    const beats = plan.beats[i]!;
    const out: ScoreNote[] = [];
    for (const part of s.parts) {
      const where = `Section ${i + 1}, ${part.instrument}`;
      for (const raw of part.notes.split(",").map((e) => e.trim()).filter(Boolean)) {
        const m = EVENT.exec(raw);
        const drum = isDrum(part.instrument);
        if (!m || m[1] === "" || drum !== (m[2] === undefined)) {
          issues.push(`${where}: "${raw.slice(0, 40)}" isn't written as ${drum ? "a beat" : "'<beat> <pitches> <length>'"}.`);
          continue;
        }
        const beat = Number(m[1]);
        if (beat >= beats) {
          issues.push(`${where}: beat ${beat} is outside the section, which has beats 0 to ${beats} (${beats} not included).`);
          continue;
        }
        if (++total > MAX_NOTES) return out;
        if (drum) {
          out.push({ instrument: part.instrument, pitch: null, beat, beats: 0, volume: part.volume, voice: [0, 1] });
          continue;
        }
        const names = m[2]!.split("+");
        const [lo, hi] = PITCHED[part.instrument as PitchedInstrument];
        const pitches = names.map(midi);
        const bad = names.filter((_, k) => pitches[k] === null || pitches[k]! < lo || pitches[k]! > hi);
        const length = Number(m[3]);
        if (bad.length) issues.push(`${where}: ${bad.join(", ")} can't be played by it.`);
        else if (!(length > 0)) issues.push(`${where}: the note at beat ${beat} needs a length above 0.`);
        else pitches.forEach((p, k) => out.push({ instrument: part.instrument, pitch: p, beat, beats: Math.min(length, 16), volume: part.volume, voice: [k, pitches.length] }));
        total += names.length - 1;
      }
    }
    return out;
  });
  if (total > MAX_NOTES) issues.push(`The score has over ${MAX_NOTES} notes; this is quiet background music.`);
  if (sections.length && sections.every((s) => s.length === 0)) issues.push("The score has no notes.");
  return { sections, issues };
}

// ---------------------------------------------------------------------------
// Beats and page turns
// ---------------------------------------------------------------------------

export interface BeatPlan {
  bpm: number;
  /** Beats per slide. */
  beats: number[];
  /** How long each slide stays, so that page turns land on a beat. */
  stays: number[];
}

/** From the middle of one page turn to the middle of the next: that's when the music changes. */
export function sectionSeconds(stays: number[]): number[] {
  const { turns, total } = reelTimeline(stays);
  const cuts = [0, ...turns.map((t) => t + REEL_TURN_SECONDS / 2), total];
  return stays.map((_, i) => cuts[i + 1]! - cuts[i]!);
}

/** Part of a section that is page turn, not slide. */
const turnShare = (i: number, n: number) => ((i > 0 ? 1 : 0) + (i < n - 1 ? 1 : 0)) * (REEL_TURN_SECONDS / 2);
const TEMPOS = Array.from({ length: 27 }, (_, i) => 64 + 2 * i); // 64 … 116
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** A few entries spread over a list. */
const spread = <T>(list: T[], n: number): T[] => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]!));

/** Most a slide may lose of its reading time, and most a Reel may grow, to fit the beat. */
const MAX_CUT = 0.35;
const MAX_GROWTH = 1.12;

/** Tempos for a new Reel: slides are held a little longer or shorter so each lasts an even number of beats. */
export function tempoOptions(stays: number[], count = 6): BeatPlan[] {
  const n = stays.length;
  const before = reelTimeline(stays).total;
  const plansFor = (step: number) =>
    TEMPOS.map((bpm): BeatPlan => {
      const beat = 60 / bpm;
      const beats = stays.map((s, i) => {
        const want = s + turnShare(i, n);
        const nearest = Math.max(step, Math.round(want / beat / step) * step);
        return nearest * beat < want - MAX_CUT ? nearest + step : nearest;
      });
      return { bpm, beats, stays: beats.map((b, i) => round3(b * beat - turnShare(i, n))) };
    }).filter((p) => p.stays.every((s) => s > 1) && reelTimeline(p.stays).total <= before * MAX_GROWTH);
  const even = plansFor(2);
  return spread(even.length ? even : plansFor(1), count);
}

/** Tempos for a finished video, whose page turns can't move: the ones that need the least bending. */
export function tempoOptionsFor(stays: number[], count = 4): BeatPlan[] {
  const lengths = sectionSeconds(stays);
  return TEMPOS.map((bpm) => {
    const beats = lengths.map((l) => Math.max(1, Math.round((l * bpm) / 60)));
    const bend = Math.max(...lengths.map((l, i) => Math.abs((beats[i]! * 60) / bpm / l - 1)));
    return { plan: { bpm, beats, stays }, bend };
  })
    .sort((a, b) => a.bend - b.bend)
    .slice(0, count)
    .map((x) => x.plan)
    .sort((a, b) => a.bpm - b.bpm);
}
