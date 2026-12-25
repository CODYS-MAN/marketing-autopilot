import { describe, expect, it } from "vitest";
import { REEL_TURN_SECONDS, reelTimeline } from "./reel";
import { type BeatPlan, readScore, type Score, sectionSeconds, tempoOptions, tempoOptionsFor } from "./score";

const plan: BeatPlan = { bpm: 80, beats: [4, 6], stays: [2.775, 4.275] };
const score = (notes: string, instrument: Score["sections"][0]["parts"][0]["instrument"] = "electric_piano", sections = 2): Score => ({
  title: "Test",
  idea: "",
  key: "C major",
  bpm: 80,
  swing: 0,
  sections: Array.from({ length: sections }, () => ({ parts: [{ instrument, volume: "medium", notes }] })),
});

describe("readScore", () => {
  it("reads chords, sharps, flats and drums", () => {
    const { sections, issues } = readScore(score("0 C4+Eb4+F#4 2, 2.5 A3 .5"), plan);
    expect(issues).toEqual([]);
    expect(sections[0]!.map((n) => [n.pitch, n.beat, n.beats])).toEqual([[60, 0, 2], [63, 0, 2], [66, 0, 2], [57, 2.5, 0.5]]);
    const drums = readScore(score("0, 1.5, 3", "kick"), plan);
    expect(drums.issues).toEqual([]);
    expect(drums.sections[1]!.map((n) => n.beat)).toEqual([0, 1.5, 3]);
  });

  it("says what can't be played", () => {
    const first = (s: Score) => readScore(s, plan).issues[0];
    expect(first(score("4 C4 1"))).toMatch(/Section 1.*beat 4 is outside/);
    expect(first(score("0 C2 1", "music_box"))).toMatch(/C2 can't be played/);
    expect(first(score("0 H4 1"))).toMatch(/isn't written as/);
    expect(first(score("0 C4 0"))).toMatch(/length above 0/);
    expect(first(score("0 C4 1", "kick"))).toMatch(/isn't written as a beat/);
    expect(first(score("0", "bass"))).toMatch(/isn't written as/);
    expect(first(score("0 C4 1", "electric_piano", 3))).toMatch(/exactly 2 sections/);
    expect(first(score(""))).toMatch(/no notes/);
    expect(first(score(Array(2000).fill("0").join(","), "hat"))).toMatch(/over 1200 notes/);
  });
});

describe("tempos", () => {
  const stays = [2.9, 4.8, 3.6, 4.1, 3.3, 2.6];

  it("fits the slides to the beat without rushing the reader", () => {
    const options = tempoOptions(stays);
    expect(options.length).toBeGreaterThan(2);
    for (const o of options) {
      sectionSeconds(o.stays).forEach((l, i) => expect(l).toBeCloseTo((o.beats[i]! * 60) / o.bpm, 2));
      o.stays.forEach((s, i) => expect(s).toBeGreaterThan(stays[i]! - 0.36));
      expect(reelTimeline(o.stays).total).toBeLessThan(reelTimeline(stays).total * 1.13);
    }
  });

  it("always has a tempo, for any number of slides", () => {
    for (let n = 1; n <= 10; n++) {
      for (const s of [2.5, 3.5, 5]) {
        expect(tempoOptions(Array(n).fill(s)).length).toBeGreaterThan(0);
        expect(tempoOptionsFor(Array(n).fill(s)).length).toBe(4);
      }
    }
  });

  it("leaves a finished video as it is", () => {
    for (const o of tempoOptionsFor(stays)) {
      expect(o.stays).toEqual(stays);
      sectionSeconds(stays).forEach((l, i) => expect(Math.abs((o.beats[i]! * 60) / o.bpm / l - 1)).toBeLessThan(0.12));
    }
  });

  it("covers the whole video", () => {
    expect(sectionSeconds(stays).reduce((a, b) => a + b)).toBeCloseTo(reelTimeline(stays).total);
    expect(sectionSeconds(stays)[1]).toBeCloseTo(4.8 + REEL_TURN_SECONDS);
  });
});
