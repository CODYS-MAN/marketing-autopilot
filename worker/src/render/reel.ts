import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REEL_FPS, REEL_HEIGHT, REEL_TURN_SECONDS, REEL_WIDTH, reelTimeline } from "@ma/core";

export interface ReelVideo {
  mp4: Buffer;
  /** The first frame as a JPEG, for the profile grid. */
  cover: Buffer;
  seconds: number;
}

export interface ReelMusic {
  /** An MP3, M4A or WAV file. */
  audio: Buffer;
  /** Seconds into the track where the Reel starts. */
  start: number;
  /** Written for this Reel: already at the right loudness, and it starts on the first beat. */
  composed?: boolean;
}

export interface ReelMaker {
  /** `slides` are images in order; `seconds` says how long each one stays on screen. No music means a silent track. */
  make(slides: Buffer[], seconds: number[], music?: ReelMusic | null): Promise<ReelVideo>;
  /** The same video with other music, or none. `seconds` is its length. */
  changeMusic(mp4: Buffer, seconds: number, music: ReelMusic | null): Promise<Buffer>;
}

/**
 * Where a slide sits in the 1080×1920 frame. Instagram covers the top, the bottom third and a
 * column on the right with its own buttons and text, and shows only the middle 1080×1350 in the
 * feed. This box keeps a 4:5 slide readable in all of them.
 */
const BOX = { x: 54, y: 270, w: 972, h: 1215 };
const BAR = { x: 134, y: 1512, w: 812, h: 6 };

export type Rgb = [number, number, number];

/** The colour around the edge of an RGB image, or null when the edge isn't one flat colour. */
export function edgeColor(rgb: Buffer, w: number, h: number, tolerance = 10): Rgb | null {
  const channels: number[][] = [[], [], []];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x += y === 0 || y === h - 1 ? 1 : w - 1) {
      for (let c = 0; c < 3; c++) channels[c]!.push(rgb[(y * w + x) * 3 + c]!);
    }
  }
  for (const v of channels) v.sort((a, b) => a - b);
  if (channels.some((v) => v[v.length - 1]! - v[0]! > tolerance)) return null;
  // The middle value, not the average: one step off already shows as a faint line around the slide.
  return channels.map((v) => v[v.length >> 1]!) as Rgb;
}

/** Left edge of the visible window on the strip of slides at time t: one eased step per page turn. */
export function windowX(turns: number[], turn = REEL_TURN_SECONDS): string {
  if (turns.length === 0) return "0";
  // p*p*(3-2*p) starts and ends gently, like a finger swipe.
  const step = (at: number) => `st(0,clip((t-${at})/${turn},0,1))*0+ld(0)*ld(0)*(3-2*ld(0))`;
  return `${REEL_WIDTH}*(${turns.map((at) => `(${step(at)})`).join("+")})`;
}

const hex = (c: Rgb) => `0x${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** The ffmpeg filter graph: slides side by side on one wide strip, a window moving over it, a progress bar. */
export function filterGraph(edges: (Rgb | null)[], seconds: number[]): string {
  const { turns, total } = reelTimeline(seconds);
  const fit = `scale=${BOX.w}:${BOX.h}:force_original_aspect_ratio=decrease:flags=lanczos`;
  const pages = edges.map((edge, i) =>
    edge
      ? // A flat edge: continue its colour over the whole frame, so no border shows. (rgb24 like
        // the probe below: other formats round colours differently.)
        `[${i}:v]format=rgb24,${fit},pad=${REEL_WIDTH}:${REEL_HEIGHT}:(ow-iw)/2:${BOX.y}+(${BOX.h}-ih)/2:color=${hex(edge)},setsar=1[p${i}]`
      : // Anything else: a blurred copy of the slide behind it.
        `[${i}:v]format=rgb24,split[a${i}][b${i}];` +
        `[a${i}]scale=108:192:force_original_aspect_ratio=increase,crop=108:192,gblur=sigma=6,scale=${REEL_WIDTH}:${REEL_HEIGHT}:flags=bicubic[bg${i}];` +
        `[b${i}]${fit}[fg${i}];[bg${i}][fg${i}]overlay=(W-w)/2:${BOX.y}+(${BOX.h}-h)/2:format=gbrp,format=rgb24,setsar=1[p${i}]`,
  );
  const dark = edges.some((e) => e && 0.299 * e[0] + 0.587 * e[1] + 0.114 * e[2] < 90);
  const ink = dark ? "white" : "black";
  const n = edges.length;
  const strip = n > 1 ? `${edges.map((_, i) => `[p${i}]`).join("")}hstack=inputs=${n}` : "[p0]null";
  return [
    ...pages,
    // One picture repeated: each frame only moves the window, which costs next to nothing.
    `${strip},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,loop=loop=-1:size=1,setpts=N/(${REEL_FPS}*TB),` +
      `crop=${REEL_WIDTH}:${REEL_HEIGHT}:x='${windowX(turns)}':y=0[v]`,
    `color=c=${ink}@0.5:s=${BAR.w}x${BAR.h}:r=${REEL_FPS},format=yuva420p[done]`,
    `color=c=${ink}@0.14:s=${BAR.w}x${BAR.h}:r=${REEL_FPS},format=yuva420p[todo]`,
    `[done][todo]hstack=inputs=2,crop=${BAR.w}:${BAR.h}:x='${BAR.w}*(1-min(t/${total},1))':y=0[bar]`,
    `[v][bar]overlay=${BAR.x}:${BAR.y}:format=yuv420[out]`,
  ].join(";");
}

/**
 * From a track to a Reel's sound: every track equally loud (what social apps play at), soft edges,
 * and an exact length. `apad` covers a gap at the end if a file is shorter than it claims.
 */
export function musicFilter(total: number, composed = false): string {
  const out = Math.min(1.5, total / 4);
  return (
    `${composed ? "" : "loudnorm=I=-16:TP=-1.5:LRA=11,"}aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${total},` +
    `${composed ? "" : "afade=t=in:d=0.2,"}afade=t=out:st=${Math.round((total - out) * 1000) / 1000}:d=${out}`
  );
}

/** The sound input: the track from its start point, repeated if it's short, or silence. */
function audioInput(file: string | null, start: number, total: number): string[] {
  return file ? ["-stream_loop", "-1", "-ss", String(start), "-i", file] : ["-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=48000:cl=stereo"];
}

/** AAC in an MP4 with the index at the front and no edit list. */
const audioArgs = (music: boolean) => ["-c:a", "aac", "-b:a", music ? "128k" : "64k", "-use_editlist", "0", "-movflags", "+faststart"];

/** What Instagram asks of a Reel: H.264 with regular keyframes, and the sound as above. */
function encodeArgs(total: number, music: boolean): string[] {
  return [
    ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-threads", "1"],
    ...["-bf", "0", "-g", String(REEL_FPS * 2), "-r", String(REEL_FPS)],
    ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"],
    ...["-t", String(total)],
    ...audioArgs(music),
  ];
}

const PROBE = { w: 108, h: 135 };
/** Fly's shared CPU can be many times slower than normal once its burst is used up. */
const TIMEOUT_MS = 10 * 60_000;

export class FfmpegReelMaker implements ReelMaker {
  constructor(private readonly ffmpeg = "ffmpeg") {}

  private run(args: string[]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      execFile(
        this.ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args],
        { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: TIMEOUT_MS },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout);
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new Error(`ffmpeg not found (${this.ffmpeg}); install it or set FFMPEG_PATH`));
          reject(new Error(`ffmpeg failed: ${stderr.toString().trim().slice(-600) || err.message}`));
        },
      );
    });
  }

  async make(slides: Buffer[], seconds: number[], music: ReelMusic | null = null): Promise<ReelVideo> {
    if (slides.length === 0 || slides.length !== seconds.length) throw new Error("A Reel needs slides and one duration per slide");
    const { total } = reelTimeline(seconds);
    const dir = await mkdtemp(join(tmpdir(), "reel-"));
    try {
      const files: string[] = [];
      const edges: (Rgb | null)[] = [];
      for (const [i, s] of slides.entries()) {
        const file = join(dir, `${i}.jpg`);
        await writeFile(file, s);
        files.push(file);
        const rgb = await this.run(["-i", file, "-vf", `scale=${PROBE.w}:${PROBE.h}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
        edges.push(edgeColor(rgb, PROBE.w, PROBE.h));
      }
      const out = join(dir, "reel.mp4");
      const cover = join(dir, "cover.jpg");
      const track = music ? join(dir, "music") : null;
      if (music && track) await writeFile(track, music.audio);
      const sound = `${files.length}:a:0`;
      await this.run([
        ...files.flatMap((f) => ["-i", f]),
        ...audioInput(track, music?.start ?? 0, total),
        ...["-filter_complex", filterGraph(edges, seconds) + (track ? `;[${sound}]${musicFilter(total, music?.composed)}[music]` : "")],
        ...["-map", "[out]", "-map", track ? "[music]" : sound],
        ...encodeArgs(total, !!track),
        out,
      ]);
      await this.run(["-i", out, "-frames:v", "1", "-q:v", "3", cover]);
      return { mp4: await readFile(out), cover: await readFile(cover), seconds: total };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async changeMusic(mp4: Buffer, seconds: number, music: ReelMusic | null): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), "reel-"));
    try {
      const [video, track, out] = [join(dir, "video.mp4"), join(dir, "music"), join(dir, "reel.mp4")];
      await writeFile(video, mp4);
      if (music) await writeFile(track, music.audio);
      await this.run([
        ...["-i", video, ...audioInput(music ? track : null, music?.start ?? 0, seconds)],
        ...["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy"],
        // Without an edit list, the sound's lead-in delays the picture by 21 ms. Counting the frames
        // anew keeps that from adding up with every change of music.
        ...["-bsf:v", `setts=ts=N/(${REEL_FPS}*TB)`],
        ...(music ? ["-af", musicFilter(seconds, music.composed)] : []),
        ...audioArgs(!!music),
        out,
      ]);
      return await readFile(out);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
