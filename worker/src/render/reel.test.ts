import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REEL_WIDTH } from "@ma/core";
import { describe, expect, it } from "vitest";
import { edgeColor, FfmpegReelMaker, filterGraph, windowX } from "./reel";

const picture = (w: number, h: number, at: (x: number, y: number) => number[]) =>
  Buffer.from(Array.from({ length: w * h }, (_, i) => at(i % w, Math.floor(i / w))).flat());

/** The value of an ffmpeg expression at time t. */
function evaluate(expr: string, t: number): number {
  const js = expr.replace(/st\(0,clip\(\(t-([\d.]+)\)\/([\d.]+),0,1\)\)\*0/g, "(v=Math.min(1,Math.max(0,(t-$1)/$2)))*0").replace(/ld\(0\)/g, "v");
  return new Function("t", `let v = 0; return ${js};`)(t) as number;
}

describe("reel picture", () => {
  it("continues a flat edge colour, whatever is in the middle", () => {
    const flat = picture(20, 20, (x, y) => (x > 4 && x < 15 && y > 4 && y < 15 ? [0, 0, 0] : [244, 243, 242]));
    expect(edgeColor(flat, 20, 20)).toEqual([244, 243, 242]);
    // JPEG noise doesn't move it.
    const noisy = picture(20, 20, (x, y) => (x === 0 && y % 5 === 0 ? [240, 243, 246] : [244, 243, 242]));
    expect(edgeColor(noisy, 20, 20)).toEqual([244, 243, 242]);
  });

  it("gives up on an edge with several colours, so a blurred background is used", () => {
    const split = picture(20, 20, (x) => (x < 10 ? [255, 0, 0] : [0, 0, 255]));
    expect(edgeColor(split, 20, 20)).toBeNull();
    expect(filterGraph([null, [1, 2, 3]], [3, 3])).toMatch(/gblur.*pad=1080:1920.*0x010203/s);
  });

  it("moves exactly one page per turn, easing in and out", () => {
    const x = windowX([3, 7], 0.5);
    expect(evaluate(x, 0)).toBe(0);
    expect(evaluate(x, 3)).toBe(0);
    expect(evaluate(x, 3.25)).toBeCloseTo(REEL_WIDTH / 2);
    expect(evaluate(x, 3.05)).toBeLessThan(REEL_WIDTH * 0.05);
    expect(evaluate(x, 5)).toBe(REEL_WIDTH);
    expect(evaluate(x, 60)).toBe(2 * REEL_WIDTH);
  });
});

const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const installed = (() => {
  try {
    execFileSync(ffmpeg, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!installed)("reel video (needs ffmpeg)", () => {
  it("makes an MP4 Instagram accepts", { timeout: 60_000 }, async () => {
    const jpeg = (color: string) => execFileSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", `color=${color}:s=1080x1350`, "-frames:v", "1", "-f", "mjpeg", "-"]);
    const r = await new FfmpegReelMaker(ffmpeg).make([jpeg("orange"), jpeg("white")], [1, 1]);
    expect(r.seconds).toBe(2.45);
    expect(r.cover.subarray(0, 2).toString("hex")).toBe("ffd8");
    // The index (moov) comes before the media data, and there is no edit list.
    const at = (box: string) => r.mp4.indexOf(box, 0, "latin1");
    expect(at("moov")).toBeGreaterThan(0);
    expect(at("moov")).toBeLessThan(at("mdat"));
    expect(at("elst")).toBe(-1);
  });

  it("mixes in a track, and swaps or removes it without touching the picture", { timeout: 120_000 }, async () => {
    const run = (args: string[]) => execFileSync(ffmpeg, ["-loglevel", "error", ...args], { maxBuffer: 1 << 26 });
    const jpeg = run(["-f", "lavfi", "-i", "color=orange:s=1080x1350", "-frames:v", "1", "-f", "mjpeg", "-"]);
    // Two seconds of silence, then two of a quiet tone: shorter than the Reel, with a slow intro.
    const tone = (hz: number) => run(["-f", "lavfi", "-i", `sine=${hz}:r=44100:d=4,volume='if(lt(t,2),0,0.2)':eval=frame`, "-f", "wav", "-"]);
    const dir = mkdtempSync(join(tmpdir(), "reel-test-"));
    const decode = (mp4: Buffer, args: string[]) => {
      const file = join(dir, "in.mp4");
      writeFileSync(file, mp4);
      return run(["-i", file, ...args, "-"]);
    };
    /** Loudest sample in a stretch of the sound, 0 to 1. */
    const peak = (mp4: Buffer, from: number, to: number) => {
      const pcm = decode(mp4, ["-ss", String(from), "-t", String(to - from), "-vn", "-ac", "1", "-f", "s16le"]);
      let max = 0;
      for (let i = 0; i + 1 < pcm.length; i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
      return max / 32768;
    };
    const picture = (mp4: Buffer) => decode(mp4, ["-an", "-c:v", "copy", "-f", "h264"]).toString("base64");
    const times = (mp4: Buffer) => decode(mp4, ["-an", "-c:v", "copy", "-f", "framecrc"]).toString();
    const seconds = (mp4: Buffer) => decode(mp4, ["-vn", "-ac", "1", "-ar", "48000", "-f", "s16le"]).length / 2 / 48000;
    try {
      const maker = new FfmpegReelMaker(ffmpeg);
      const r = await maker.make([jpeg, jpeg, jpeg], [2, 2, 2], { audio: tone(440), start: 2 });
      expect(r.seconds).toBe(6.9);
      expect(peak(r.mp4, 0.5, 1.5)).toBeGreaterThan(0.05);
      expect(seconds(r.mp4)).toBeCloseTo(6.9, 0);
      // It fades out at the end.
      expect(peak(r.mp4, 6.8, 6.9)).toBeLessThan(0.05);

      const other = await maker.changeMusic(r.mp4, r.seconds, { audio: tone(880), start: 0 });
      expect(peak(other, 0.5, 1.5)).toBeLessThan(0.01); // the slow intro, not the first track
      expect(peak(other, 2.5, 3.5)).toBeGreaterThan(0.05);
      expect(peak(other, 6.3, 6.6)).toBeGreaterThan(0.005); // the track started over
      const silent = await maker.changeMusic(other, r.seconds, null);
      expect(peak(silent, 0, 6.9)).toBeLessThan(0.001);
      for (const mp4 of [other, silent]) {
        expect(picture(mp4) === picture(r.mp4)).toBe(true);
        expect(times(mp4)).toBe(times(r.mp4));
        expect(mp4.indexOf("moov", 0, "latin1")).toBeLessThan(mp4.indexOf("mdat", 0, "latin1"));
        expect(mp4.indexOf("elst", 0, "latin1")).toBe(-1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says what is wrong when it can't", async () => {
    await expect(new FfmpegReelMaker("/no/such/ffmpeg").make([Buffer.from("x")], [1])).rejects.toThrow(/ffmpeg not found/);
    await expect(new FfmpegReelMaker(ffmpeg).make([Buffer.from("not a picture")], [1])).rejects.toThrow(/ffmpeg failed/);
    await expect(new FfmpegReelMaker(ffmpeg).make([], [])).rejects.toThrow(/needs slides/);
  });
});
