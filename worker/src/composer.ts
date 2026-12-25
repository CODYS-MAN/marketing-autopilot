import { type BeatPlan, DRUMS, PITCHED, plainSlideText, readScore, type Score, ScoreSchema, type Slide } from "@ma/core";
import type { StructuredStream } from "./claude";
import { PermanentJobError } from "./generation";
import { validatedCall } from "./playbooks/designer";

/** Claude writes the music for a Reel as a score; worker/src/render/synth.ts plays it. */

export interface ComposeInput {
  title: string;
  /** Slides of the carousel, when we know their text. */
  slides: Slide[] | null;
  /** Tempos to choose from, each with its beats per slide. */
  plans: BeatPlan[];
  /** Earlier music, newest first, so Reels don't all sound the same. */
  recent: Pick<Score, "title" | "key" | "bpm" | "idea">[];
  /** The music this Reel has now, when someone asked for another. */
  replaces?: Pick<Score, "title" | "key" | "bpm" | "idea"> | null;
}

/** A score and the timing it was written for. */
export interface Composition {
  score: Score;
  plan: BeatPlan;
}

const noteName = (n: number) => `${["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"][n % 12]}${Math.floor(n / 12) - 1}`;
const INSTRUMENT_NOTES: Record<keyof typeof PITCHED, string> = {
  electric_piano: "warm Rhodes; chords and melodies",
  plucked_strings: "harp or guitar-like, rings on; arpeggios",
  pizzicato: "short plucked strings; light, playful rhythm",
  music_box: "small and bright; a sparse melody",
  bell: "soft, long; single accents",
  clarinet: "breathy and singing; one note at a time",
  string_pad: "slow swell; long held chords under the rest",
  bass: "round and deep; one note at a time",
};

export function composerSystemPrompt(): string {
  return `You compose short instrumental background music for Instagram Reels. A Reel pages through text slides, a few seconds each, and people read while it plays. A synthesizer plays your score exactly as written, so what you write is all there is to hear.

<instruments>
${Object.entries(PITCHED)
  .map(([name, [lo, hi]]) => `- ${name} (${noteName(lo)} to ${noteName(hi)}): ${INSTRUMENT_NOTES[name as keyof typeof PITCHED]}`)
  .join("\n")}
- Drums: ${DRUMS.join(", ")}
</instruments>

<notation>
The score has one section per slide, and a section starts exactly when the page turns. Beats count from 0 within each section and can be fractions (0.5 is an eighth, 0.25 a sixteenth). A note may start anywhere before the section's last beat ends, and may ring on into the next section.
Pitched parts are lists of "<beat> <pitches joined by +> <length in beats>": "0 D3+A3+F4 2, 2.5 E4 0.5". Middle C is C4. Drum parts are lists of beats: "0, 2, 2.5".
An instrument may have two parts in a section when it plays both chords and melody, or needs two volumes.
</notation>

<craft>
- It should sound like one finished piece: one key, a chord progression that moves (sevenths and ninths suit this style), and a short motif that returns and varies.
- Put something on beat 0 of every section, so each page turn is felt. Change the chord there.
- The first section has to interest someone in its first second: start with the groove or the motif, not with silence or a slow swell.
- Follow the story of the slides. A problem can be sparse or tense; the way out opens up with more movement, a higher melody or the full beat. The last section resolves and lets the final chord ring.
- Leave room for reading: a few instruments at a time (usually three to five), a melody with rests, no fast runs. Keep chords between C3 and C5 with their notes spread, bass alone below that, melody above.
- Two instruments never hold notes a semitone apart. Put a major seventh or a ninth high in the chord, away from its neighbour.
- Lead smoothly from chord to chord: keep shared notes and move the others by a step or two.
- Write drums that carry on across page turns, with small variations and a fill before a change. A calm piece may have none.
- Write original music. Don't quote or imitate a melody you know.
</craft>`;
}

const describe = (m: Pick<Score, "title" | "key" | "bpm" | "idea">) => `- "${m.title}", ${m.key}, ${m.bpm} bpm: ${m.idea}`;

export function composeRequest(input: ComposeInput): string {
  const n = input.plans[0]!.beats.length;
  const slides = Array.from({ length: n }, (_, i) => {
    const text = input.slides?.[i]?.fields.map((f) => plainSlideText(f.value).trim()).filter(Boolean).join(" / ");
    return `${i + 1}. ${text || "(picture)"}`;
  }).join("\n");
  const recent = input.recent.length ? `\n\nEarlier Reels had this music. Make this one clearly different in mood, key, tempo or instruments:\n${input.recent.map(describe).join("\n")}` : "";
  const replaces = input.replaces ? `\n\nThe reviewer listened to this music for the Reel and asked for something else:\n${describe(input.replaces)}` : "";
  return `Compose the music for this Reel, "${input.title}", with ${n} sections.

<slides>
${slides}
</slides>

Pick one of these tempos; each fixes how many beats every section has:
${input.plans.map((p) => `- ${p.bpm} bpm: ${p.beats.map((b, i) => `section ${i + 1} has ${b}`).join(", ")}`).join("\n")}${recent}${replaces}`;
}

/** A score that can be played, or an error. */
export async function composeScore(call: StructuredStream, model: string, input: ComposeInput): Promise<Composition> {
  const planOf = (s: Score) => input.plans.find((p) => p.bpm === s.bpm);
  const { output, issues } = await validatedCall(
    call,
    { model, system: composerSystemPrompt(), first: { role: "user", content: composeRequest(input) }, schema: ScoreSchema, effort: "medium" },
    (score) => {
      const plan = planOf(score);
      if (!plan) return [{ code: "tempo", message: `bpm must be one of ${input.plans.map((p) => p.bpm).join(", ")}.` }];
      return readScore(score, plan)
        .issues.slice(0, 20)
        .map((message) => ({ code: "score", message }));
    },
  );
  if (issues.length) throw new PermanentJobError(`Claude's score can't be played: ${issues[0]!.message}`);
  return { score: output, plan: planOf(output)! };
}
