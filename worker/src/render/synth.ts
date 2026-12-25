import { type BeatPlan, type Drum, type PitchedInstrument, readScore, type Score, type ScoreNote, sectionSeconds } from "@ma/core";

/**
 * Plays a score. Every sound is synthesised here, with no recordings or samples; the instruments
 * come from the sound kit of the "consistency" video series.
 */

const SR = 44100;
const TAU = Math.PI * 2;
type Sound = Float32Array;

const hz = (n: number) => 440 * 2 ** ((n - 69) / 12);
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
function rng(seed: number): () => number {
  let a = (seed * 2654435761) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const make = (len: number, f: (t: number, i: number) => number): Sound => {
  const o = new Float32Array(Math.max(1, Math.floor(len * SR)));
  for (let i = 0; i < o.length; i++) o[i] = f(i / SR, i);
  return o;
};
const lowpass = (x: Sound, fc: number): Sound => {
  const a = 1 - Math.exp((-TAU * fc) / SR);
  let y = 0;
  return x.map((v) => (y += a * (v - y)));
};
const highpass = (x: Sound, fc: number): Sound => {
  const l = lowpass(x, fc);
  return x.map((v, i) => v - l[i]!);
};
/** Fast attack, exponential decay, no click at the end. */
const env = (t: number, attack: number, decay: number, len: number) => Math.min(1, t / attack) * Math.exp(-t / decay) * clamp((len - t) / 0.03);
const noise = (seed: number) => {
  const r = rng(seed);
  return () => r() * 2 - 1;
};

/** A string set off by a burst of noise (Karplus-Strong). */
function pluck(n: number, len: number, o: { bright: number; pick: number; ring?: number }): Sound {
  const f = hz(n);
  const period = SR / f - 0.5;
  const size = Math.floor(period);
  const frac = period - size;
  const tune = (1 - frac) / (1 + frac);
  const r = rng(n * 7 + 3);
  const burst = new Float32Array(size);
  let z = 0;
  for (let i = 0; i < size; i++) burst[i] = z += o.bright * (r() * 2 - 1 - z);
  const at = Math.max(1, Math.floor(size * o.pick));
  const line = burst.map((v, i) => v - 0.8 * burst[(i + size - at) % size]!);
  const damp = Math.exp(-6.9 / ((o.ring ?? clamp(2.6 - (n - 50) * 0.03, 0.9, 3)) * f));
  let [p, last, ax, ay] = [0, 0, 0, 0];
  const total = Math.floor(len * SR);
  return make(len, (_, i) => {
    const v = line[p]!;
    const av = (v + last) * 0.5 * damp;
    last = v;
    const y = tune * av + ax - tune * ay;
    ax = av;
    ay = y;
    line[p] = y;
    p = (p + 1) % size;
    return v * clamp(i / 40) * clamp((total - i) / 1200);
  });
}

interface Voice {
  /** Seconds a note goes on sounding after its written end. */
  tail: number;
  gain: number;
  reverb: number;
  pan: number;
  play(pitch: number, len: number): Sound;
}

const VOICES: Record<PitchedInstrument, Voice> = {
  electric_piano: {
    tail: 0.35,
    gain: 0.17,
    reverb: 0.25,
    pan: -0.05,
    play(n, len) {
      const f = hz(n);
      return make(len, (t) => {
        const m = Math.sin(TAU * f * 14 * t) * 0.2 * Math.exp(-t / 0.07) + Math.sin(TAU * f * t) * 0.7 * Math.exp(-t / 0.9);
        return Math.sin(TAU * f * t + m) * env(t, 0.006, 1.6, len) * (1 + 0.06 * Math.sin(TAU * 4.6 * t));
      });
    },
  },
  plucked_strings: { tail: 0.9, gain: 0.34, reverb: 0.3, pan: -0.2, play: (n, len) => pluck(n, len, { bright: 0.55, pick: 0.2 }) },
  pizzicato: {
    tail: 0.25,
    gain: 0.5,
    reverb: 0.2,
    pan: 0.2,
    play: (n, len) => lowpass(pluck(n, Math.min(len, 0.5), { bright: 0.4, pick: 0.3, ring: 0.5 }), 2600).map((v, i) => v * Math.exp(-i / SR / 0.16) * 1.5),
  },
  music_box: {
    tail: 0.8,
    gain: 0.13,
    reverb: 0.4,
    pan: 0.25,
    play(n, len) {
      const f = hz(n);
      return make(len, (t) => (Math.sin(TAU * f * t) + 0.35 * Math.sin(TAU * f * 3.01 * t) * Math.exp(-t / 0.12) + 0.12 * Math.sin(TAU * f * 6.27 * t) * Math.exp(-t / 0.04)) * env(t, 0.002, 0.55, len));
    },
  },
  bell: {
    tail: 1.5,
    gain: 0.12,
    reverb: 0.5,
    pan: 0.3,
    play(n, len) {
      const f = hz(n);
      // Partials in tune with chords, unlike a real church bell.
      const partials = [[1, 1, 1.4], [2, 0.5, 0.9], [3, 0.18, 0.5], [4.1, 0.12, 0.25]] as const;
      return make(len, (t) => partials.reduce((s, [m, g, d]) => s + Math.sin(TAU * f * m * t) * g * Math.exp(-t / d), 0) * clamp(t / 0.003) * clamp((len - t) / 0.1));
    },
  },
  clarinet: {
    tail: 0.06,
    gain: 0.12,
    reverb: 0.4,
    pan: 0.15,
    play(n, len) {
      const f = hz(n);
      const r = noise(n + 9);
      let [ph, breath] = [0, 0];
      return make(len, (t) => {
        ph += (TAU * f * (1 + 0.004 * Math.sin(TAU * 5 * t) * clamp((t - 0.12) / 0.2))) / SR;
        breath += 0.2 * (r() - breath);
        return (Math.sin(ph) + 0.36 * Math.sin(3 * ph) + 0.15 * Math.sin(5 * ph) + 0.1 * Math.sin(2 * ph) + breath * 0.12) * 0.6 * clamp(t / 0.04) * clamp((len - t) / 0.07);
      });
    },
  },
  string_pad: {
    tail: 0.5,
    gain: 0.16,
    reverb: 0.4,
    pan: 0,
    play(n, len) {
      const f = hz(n);
      const r = rng(n + 5);
      const saws = Array.from({ length: 5 }, () => ({ p: r(), d: 1 + (r() - 0.5) * 0.01, v: 4.6 + r() * 1.2, q: r() * 6 }));
      const attack = Math.min(0.35, len / 3);
      const x = make(len, (t) => {
        let s = 0;
        for (const k of saws) {
          k.p += (f * k.d * (1 + 0.003 * Math.sin(TAU * k.v * t + k.q))) / SR;
          s += (k.p % 1) * 2 - 1;
        }
        return (s / 5) * clamp(t / attack) * clamp((len - t) / 0.5);
      });
      return lowpass(lowpass(x, 1300), 1900);
    },
  },
  bass: {
    tail: 0.08,
    gain: 0.24,
    reverb: 0.02,
    pan: 0,
    play(n, len) {
      const f = hz(n);
      // Overtones, because a phone can't play the lowest one: the ear fills it in.
      return make(len, (t) => {
        const over = 0.5 * Math.sin(TAU * 2 * f * t) + 0.3 * Math.sin(TAU * 3 * f * t) * Math.exp(-t / 0.5) + 0.15 * Math.sin(TAU * 4 * f * t) * Math.exp(-t / 0.3);
        return Math.tanh(1.5 * (Math.sin(TAU * f * t) + over)) * 0.72 * env(t, 0.01, 1.3, len);
      });
    },
  },
};

const DRUM_KIT: Record<Drum, { gain: number; reverb: number; pan: number; play(): Sound }> = {
  kick: { gain: 0.38, reverb: 0, pan: 0, play: () => make(0.36, (t) => Math.sin(TAU * (48 * t + (62 / 34) * (1 - Math.exp(-34 * t)))) * Math.exp(-t / 0.12) * Math.min(1, t / 0.002)) },
  snare: {
    gain: 0.24,
    reverb: 0.15,
    pan: 0.05,
    play() {
      const r = noise(41);
      const n = highpass(lowpass(make(0.22, (t) => r() * Math.exp(-t / 0.055)), 3800), 500);
      return n.map((v, i) => v + Math.sin((TAU * 196 * i) / SR) * Math.exp(-i / SR / 0.045) * 0.4);
    },
  },
  hat: { gain: 0.13, reverb: 0.02, pan: 0.25, play: () => ((r) => lowpass(highpass(make(0.14, (t) => r() * Math.exp(-t / 0.028)), 6200), 10500))(noise(42)) },
  shaker: { gain: 0.12, reverb: 0.05, pan: -0.3, play: () => ((r) => lowpass(highpass(make(0.16, (t) => r() * Math.min(1, t / 0.008) * Math.exp(-t / 0.04)), 4600), 9000))(noise(43)) },
};

const VOLUME = { soft: 0.6, medium: 1, loud: 1.4 } as const;

/** Reverb: eight delays feeding each other. */
function room(send: Sound): [Sound, Sound] {
  const lines = [1423, 1777, 1999, 2221, 2503, 2797, 3109, 3491].map((d) => new Float32Array(d));
  const at = lines.map(() => 0);
  const damped = lines.map(() => 0);
  const [left, right] = [new Float32Array(send.length), new Float32Array(send.length)];
  const x = highpass(send, 180);
  const pre = Math.floor(0.018 * SR);
  for (let i = 0; i < x.length; i++) {
    const input = i >= pre ? x[i - pre]! : 0;
    let sum = 0;
    for (let j = 0; j < 8; j++) sum += damped[j] = damped[j]! + 0.66 * (lines[j]![at[j]!]! - damped[j]!);
    for (let j = 0; j < 8; j++) {
      lines[j]![at[j]!] = input * (j % 2 ? 0.5 : -0.5) + 0.8 * (damped[j]! - sum * 0.25);
      at[j] = (at[j]! + 1) % lines[j]!.length;
    }
    left[i] = damped[0]! + damped[2]! - damped[4]! + damped[6]!;
    right[i] = damped[1]! - damped[3]! + damped[5]! + damped[7]!;
  }
  return [left, right];
}

/** Later eighths, for a laid-back feel: the first half of a beat gets longer, the second shorter. */
const swung = (beat: number, swing: number) => {
  const whole = Math.floor(beat);
  const f = beat - whole;
  const half = 0.5 + swing / 6;
  return whole + (f <= 0.5 ? f * 2 * half : half + (f - 0.5) * 2 * (1 - half));
};

/** Average loudness of the louder parts. Only what a phone can play counts, or a bass line would pass for loud music. */
function loudness(l: Sound, r: Sound): number {
  const step = Math.floor(0.4 * SR);
  const [a, b] = [highpass(l, 200), highpass(r, 200)];
  const powers: number[] = [];
  for (let i = 0; i + step <= a.length; i += step) {
    let s = 0;
    for (let j = i; j < i + step; j++) s += a[j]! ** 2 + b[j]! ** 2;
    powers.push(s / step);
  }
  const top = powers.sort((x, y) => y - x).slice(0, Math.max(1, Math.ceil(powers.length * 0.7)));
  return 10 * Math.log10(top.reduce((s, p) => s + p, 0) / top.length + 1e-12) - 0.7;
}

/** Quiet sections come up most of the way, so they can still be heard on a phone. */
function evenOut(l: Sound, r: Sound, lengths: number[]): void {
  let at = 0;
  const parts = lengths.map((s) => {
    const from = Math.round(at * SR);
    at += s;
    const to = Math.min(l.length, Math.round(at * SR));
    return { from, to, db: loudness(l.subarray(from, to), r.subarray(from, to)) };
  });
  const top = Math.max(...parts.map((p) => p.db));
  const gains = parts.map((p) => (p.db < -70 ? 1 : 10 ** (Math.min(7, Math.max(0, top - p.db - 1) * 0.7) / 20)));
  // Slide into the new level just before the page turns, so its first beat is already right.
  const slide = Math.round(0.15 * SR);
  parts.forEach((p, i) => {
    const next = gains[i + 1] ?? gains[i]!;
    for (let k = p.from; k < p.to; k++) {
      const g = gains[i]! + (next - gains[i]!) * clamp((k - (p.to - slide)) / slide);
      l[k]! *= g;
      r[k]! *= g;
    }
  });
}

const TARGET_LOUDNESS = -16;
const CEILING = 0.85;
/** Straight below 60% of the ceiling, bending gently towards it above. */
const soften = (v: number) => {
  const knee = CEILING * 0.6;
  const a = Math.abs(v);
  return a <= knee ? v : Math.sign(v) * (knee + (CEILING - knee) * Math.tanh((a - knee) / (CEILING - knee)));
};

function wav(l: Sound, r: Sound): Buffer {
  const b = Buffer.alloc(44 + l.length * 4);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + l.length * 4, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(l.length * 4, 40);
  for (let i = 0; i < l.length; i++) {
    b.writeInt16LE(Math.round(l[i]! * 32767), 44 + i * 4);
    b.writeInt16LE(Math.round(r[i]! * 32767), 46 + i * 4);
  }
  return b;
}

/** Other jobs of the worker get a turn between notes. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The score as a WAV file, exactly as long as the Reel. */
export async function playScore(score: Score, plan: BeatPlan): Promise<Buffer> {
  const { sections, issues } = readScore(score, plan);
  if (issues.length) throw new Error(`The score can't be played: ${issues.slice(0, 3).join(" ")}`);
  const lengths = sectionSeconds(plan.stays);
  const size = Math.ceil(lengths.reduce((a, b) => a + b, 0) * SR);
  const [left, right, send] = [new Float32Array(size), new Float32Array(size), new Float32Array(size)];
  const kicks: number[] = [];
  const sounds = new Map<string, Sound>();
  const human = rng(score.sections.length + Math.round(score.bpm * 10));

  const add = (s: Sound, seconds: number, gain: number, pan: number, reverb: number) => {
    const at = Math.max(0, Math.round(seconds * SR));
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    for (let i = 0, k = at; i < s.length && k < size; i++, k++) {
      const v = s[i]!;
      left[k]! += v * gl;
      right[k]! += v * gr;
      send[k]! += v * gain * reverb;
    }
  };
  const cached = (key: string, f: () => Sound) => {
    let s = sounds.get(key);
    if (!s) sounds.set(key, (s = f()));
    return s;
  };

  let start = 0;
  for (const [i, notes] of sections.entries()) {
    const beat = lengths[i]! / plan.beats[i]!;
    const timeOf = (n: ScoreNote) => start + swung(n.beat, score.swing) * beat;
    for (const n of notes) {
      // Tiny differences in time and strength, as a player would have.
      const gain = VOLUME[n.volume] * (0.93 + 0.14 * human());
      if (n.pitch === null) {
        const d = DRUM_KIT[n.instrument as Drum];
        const t = timeOf(n);
        if (n.instrument === "kick") kicks.push(t);
        add(cached(n.instrument, () => d.play()), t, d.gain * gain, d.pan, d.reverb);
      } else {
        const v = VOICES[n.instrument as PitchedInstrument];
        const len = Math.round((n.beats * beat + v.tail) * 50) / 50;
        const [k, of] = n.voice;
        // Chords: spread left to right, and quieter per note so a big chord isn't a loud one.
        const pan = v.pan + (of > 1 ? (k / (of - 1) - 0.5) * 0.5 : 0);
        add(cached(`${n.instrument}:${n.pitch}:${len}`, () => v.play(n.pitch!, len)), timeOf(n) + k * 0.006 + human() * 0.006, (v.gain * gain) / Math.sqrt(of) ** 0.7, pan, v.reverb);
      }
      await breathe();
    }
    start += lengths[i]!;
  }

  // The kick pushes everything else back for a moment, then the room and an even loudness.
  const [wetL, wetR] = room(send);
  await breathe();
  const duck = new Float32Array(size).fill(1);
  for (const t of kicks) {
    const at = Math.round(t * SR);
    for (let i = 0; i < SR * 0.25 && at + i < size; i++) duck[at + i] = Math.min(duck[at + i]!, 1 - 0.18 * Math.exp(-i / SR / 0.09));
  }
  const mix = (dry: Sound, wet: Sound) => highpass(dry.map((v, i) => v * duck[i]! + wet[i]! * 0.5), 28);
  const [l, r] = [mix(left, wetL), mix(right, wetR)];
  await breathe();
  evenOut(l, r, lengths);
  const gain = 10 ** ((TARGET_LOUDNESS - loudness(l, r)) / 20);
  return wav(l.map((v) => soften(v * gain)), r.map((v) => soften(v * gain)));
}
