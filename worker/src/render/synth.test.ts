import type { BeatPlan, Score } from "@ma/core";
import { describe, expect, it } from "vitest";
import { playScore } from "./synth";

const plan: BeatPlan = { bpm: 120, beats: [4, 4], stays: [1.775, 1.775] };
const score = (first: Score["sections"][0]["parts"], second: Score["sections"][0]["parts"]): Score => ({ title: "T", idea: "", key: "A minor", bpm: 120, swing: 0, sections: [{ parts: first }, { parts: second }] });
const samples = (w: Buffer) => Array.from({ length: (w.length - 44) / 4 }, (_, i) => w.readInt16LE(44 + i * 4) / 32768);
const peak = (x: number[], from: number, to: number) => Math.max(...[...Array(Math.floor((to - from) * 100)).keys()].map((k) => Math.max(...x.slice((from + k / 100) * 44100, (from + (k + 1) / 100) * 44100).map(Math.abs))));

describe("playScore", () => {
  it("is as long as the video, starts sections with the page turns and never clips", async () => {
    const w = await playScore(score([], [{ instrument: "bass", volume: "loud", notes: "0 A1 2" }, { instrument: "kick", volume: "loud", notes: "0, 1, 2, 3" }]), plan);
    const x = samples(w);
    expect(x.length / 44100).toBeCloseTo(4, 3);
    expect(peak(x, 0, 1.95)).toBe(0);
    expect(peak(x, 2, 2.2)).toBeGreaterThan(0.2);
    expect(peak(x, 0, 4)).toBeLessThan(0.86);
  });

  it("plays every instrument", async () => {
    const pitched = ["electric_piano", "plucked_strings", "pizzicato", "music_box", "bell", "clarinet", "string_pad"] as const;
    for (const instrument of pitched) {
      const x = samples(await playScore(score([{ instrument, volume: "medium", notes: "0 A4 1" }], []), plan));
      expect(peak(x, 0.05, 0.4), instrument).toBeGreaterThan(0.1);
      expect(x.every(Number.isFinite), instrument).toBe(true);
    }
    for (const instrument of ["kick", "snare", "hat", "shaker"] as const) {
      expect(peak(samples(await playScore(score([{ instrument, volume: "medium", notes: "0" }], []), plan)), 0, 0.2), instrument).toBeGreaterThan(0.05);
    }
  });

  it("sounds the same every time", async () => {
    const s = score([{ instrument: "electric_piano", volume: "soft", notes: "0 A3+C4+E4 2" }], [{ instrument: "hat", volume: "soft", notes: "0, .5, 1" }]);
    expect((await playScore(s, plan)).equals(await playScore(s, plan))).toBe(true);
  });

  it("lifts quiet sections so they're heard on a phone", async () => {
    const part = (volume: "soft" | "loud", n: number) => Array.from({ length: n }, () => ({ instrument: "electric_piano" as const, volume, notes: "0 C4+E4+G4 2, 2 C4+E4+G4 2" }));
    const x = samples(await playScore(score(part("loud", 3), part("soft", 1)), plan));
    const ratio = peak(x, 0.2, 1.8) / peak(x, 2.3, 3.8);
    expect(ratio).toBeGreaterThan(1.1);
    expect(ratio).toBeLessThan(4);
  });

  it("refuses a broken score", async () => {
    await expect(playScore(score([{ instrument: "bass", volume: "loud", notes: "9 A1 2" }], []), plan)).rejects.toThrow(/can't be played/);
  });
});
