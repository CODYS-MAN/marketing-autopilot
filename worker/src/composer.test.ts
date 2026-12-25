import { type Score, tempoOptions } from "@ma/core";
import { describe, expect, it } from "vitest";
import type { StructuredStream } from "./claude";
import { composeRequest, composerSystemPrompt, composeScore } from "./composer";
import { PermanentJobError } from "./generation";

const plans = tempoOptions([3, 4, 3]);
const score = (bpm: number, notes = "0 C4+E4 1"): Score => ({
  title: "Desk Light",
  idea: "calm",
  key: "C major",
  bpm,
  swing: 0,
  sections: [1, 2, 3].map(() => ({ parts: [{ instrument: "electric_piano", volume: "medium", notes }] })),
});
const input = { title: "Cards", slides: [{ layout: "hook", fields: [{ name: "h", value: "Stop [[scrolling]]" }] }], plans, recent: [] };
/** Answers with each score in turn and keeps what it was asked. */
function fake(...answers: Score[]) {
  const asked: string[] = [];
  const call = (async (req: { messages: { content: unknown }[] }) => {
    asked.push(String(req.messages.at(-1)!.content));
    return answers[Math.min(asked.length, answers.length) - 1];
  }) as unknown as StructuredStream;
  return { call, asked };
}

describe("composeScore", () => {
  it("returns the score with the timing of its tempo", async () => {
    const { call } = fake(score(plans[1]!.bpm));
    expect(await composeScore(call, "m", input)).toEqual({ score: score(plans[1]!.bpm), plan: plans[1] });
  });

  it("asks again when the score can't be played", async () => {
    const { call, asked } = fake(score(300), score(plans[0]!.bpm, "99 C4 1"), score(plans[0]!.bpm));
    expect((await composeScore(call, "m", input)).plan).toEqual(plans[0]);
    expect(asked[1]).toMatch(/bpm must be one of/);
    expect(asked[2]).toMatch(/beat 99 is outside/);
  });

  it("gives up for good after a few tries", async () => {
    await expect(composeScore(fake(score(300)).call, "m", input)).rejects.toThrow(PermanentJobError);
  });
});

describe("prompts", () => {
  it("shows the slides, the tempos and what not to repeat", () => {
    const old = { title: "Old One", key: "D minor", bpm: 80, idea: "moody" };
    const text = composeRequest({ ...input, recent: [old], replaces: { ...old, title: "Not This" } });
    expect(text).toContain("1. Stop scrolling");
    expect(text).toContain("2. (picture)");
    for (const p of plans) expect(text).toContain(`${p.bpm} bpm: section 1 has ${p.beats[0]}`);
    expect(text).toContain('"Old One", D minor');
    expect(text).toMatch(/asked for something else:\n- "Not This"/);
  });

  it("gives every instrument its range", () => {
    expect(composerSystemPrompt()).toContain("bass (E1 to G3)");
    expect(composerSystemPrompt()).toContain("music_box (C4 to C7)");
  });
});
