import type { OpenedVideos, VideoFrames } from "@ma/core";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { log } from "../log";

/**
 * Takes a few pictures out of the video of an ad, from Meta's own page for it (`ad_snapshot_url` in
 * https://www.facebook.com/ads/library/api/, read 2027-01-02: single ads may be opened for analysis).
 *
 * - The address contains the person's token. It is never returned, stored or logged, and neither is the
 *   text of an error, which can quote it.
 * - The pictures are only shown to Claude. Nothing of the video is kept.
 * - If Meta shows anything else than the ad (a login, a check), there is no video and the ad is skipped.
 */

const WIDTH = 216;
const HEIGHT = 384;
/** Where in the video; the first one right after the start, because that's the hook. */
const MOMENTS = [0, 0.12, 0.3, 0.5, 0.7, 0.9];
/**
 * Long, because Fly.io slows the server down to an eighth of a processor once it has used up its allowance
 * (https://docs.fly.io/machines/cpu-performance, read 2027-01-02). The first ad took 50 seconds in a test like that.
 */
const PAGE_MS = 90_000;
const SEEK_MS = 3000;
/** An ad that is on the page this long without a video has none any more. */
const REMOVED_MS = 5000;
/** For all of them, so a slow day doesn't hold up the other jobs. */
const ALL_MS = 4 * 60_000;
/**
 * Almost all of the work is the code of Meta's page, 5 MB that the video doesn't start without. The browser keeps
 * it from ad to ad, which halves the work (2.7 → 1.3 seconds of a processor per ad), but only as long as nobody
 * uses `route()`: that switches its cache off. So what may load is decided by these settings instead.
 */
const ARGS = [
  `--host-resolver-rules=${["MAP * ~NOTFOUND", ...["facebook.com", "fbcdn.net", "fbsbx.com"].map((h) => `EXCLUDE *.${h}`)].join(", ")}`,
  "--blink-settings=imagesEnabled=false",
];
const SKIP = ["*.css*", "*.woff2*", "http://*"];

export type WatchAds = (token: string, adIds: string[]) => Promise<OpenedVideos>;

export function chromeWatcher(opts: { executablePath?: string } = {}): WatchAds {
  return async (token, adIds) => {
    const frames = new Map<string, VideoFrames>();
    const queue = adIds.filter((id) => /^\d+$/.test(id));
    const removed: string[] = [];
    if (queue.length === 0) return { frames, removed, left: [] };
    const started = Date.now();
    const browser = await chromium.launch({ args: ARGS, ...(opts.executablePath ? { executablePath: opts.executablePath } : { channel: "chrome" }) });
    try {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, locale: "en-US" });
      // One after the other in one tab: the processor is the limit, so several at once only make each other late.
      let page: Page | null = null;
      while (queue.length > 0 && Date.now() - started < ALL_MS) {
        const id = queue.shift()!;
        if (!page) {
          page = await openPage(context);
          page.once("crash", () => (page = null));
        }
        const seen = await framesOf(page, id, `https://www.facebook.com/ads/archive/render_ad/?id=${id}&access_token=${encodeURIComponent(token)}`);
        if (seen === "removed") removed.push(id);
        else if (seen) frames.set(id, seen);
      }
    } finally {
      await browser.close();
    }
    log.info("ad videos looked at", { asked: adIds.length, opened: frames.size, removed: removed.length, left: queue.length, ms: Date.now() - started });
    return { frames, removed, left: queue };
  };
}

async function openPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  const settings = await context.newCDPSession(page);
  await settings.send("Network.enable");
  await settings.send("Network.setBlockedURLs", { urls: SKIP });
  return page;
}

/** The little of a web page that the functions below use; they run there, not here. */
declare const document: { querySelector(s: "video"): Video | null; body: { innerText: string; dataset: Record<string, string>; replaceChildren(v: Video): void } | null };
declare const performance: { now(): number };
interface Video {
  readyState: number; duration: number; currentTime: number; muted: boolean; controls: boolean;
  style: { cssText: string };
  onseeked: (() => void) | null;
  pause(): void;
  removeAttribute(name: string): void;
}

/** Functions, not text: Meta's page refuses to run text as code. */
async function framesOf(page: Page, id: string, url: string): Promise<VideoFrames | "removed" | null> {
  try {
    await page.goto(url, { waitUntil: "commit", timeout: PAGE_MS });
    const found = await page.waitForFunction(({ id, ms }) => {
      const v = document.querySelector("video");
      if (v) return v.readyState >= 1 && v.duration > 0 ? "video" : null;
      // The ad is there, with its number, but without a video: give it a moment, then it was taken down.
      const body = document.body;
      if (!body?.innerText.includes(id)) return null;
      body.dataset.since ??= String(performance.now());
      return performance.now() - Number(body.dataset.since) > ms ? "removed" : null;
    }, { id, ms: REMOVED_MS }, { timeout: PAGE_MS, polling: 250 });
    if ((await found.jsonValue()) === "removed") return "removed";
    // Alone on the page, so nothing of the page around it gets into the picture.
    const seconds = await page.evaluate(({ w, h }) => {
      const v = document.querySelector("video")!;
      v.muted = true;
      v.pause();
      v.controls = false;
      v.removeAttribute("poster");
      document.body!.replaceChildren(v);
      v.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;object-fit:contain;background:#000;z-index:9`;
      return v.duration;
    }, { w: WIDTH, h: HEIGHT });
    const pictures: Uint8Array[] = [];
    for (const m of MOMENTS) {
      await page.evaluate(({ at, ms }) => new Promise<void>((done) => {
        const v = document.querySelector("video")!;
        v.onseeked = () => done();
        setTimeout(done, ms);
        v.currentTime = at;
      }), { at: Math.max(0.3, seconds * m), ms: SEEK_MS });
      pictures.push(await page.screenshot({ type: "jpeg", quality: 75, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } }));
    }
    return { seconds, pictures };
  } catch {
    return null;
  }
}
