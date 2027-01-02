import type { VideoFrames } from "@ma/core";
import { type Browser, type BrowserContext, chromium } from "playwright-core";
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
const AT_ONCE = 3;
const PAGE_MS = 15_000;
const SEEK_MS = 3000;
/** Together, so a slow day at Meta doesn't hold up the other jobs. */
const ALL_MS = 4 * 60_000;
/** What the video doesn't need. Most of the time goes into the page's own code, which it does need: about 4 seconds of one processor for each ad. */
const SKIP = ["font", "image", "stylesheet"];
const ALLOWED = /(^|\.)(facebook\.com|fbcdn\.net|fbsbx\.com)$/;

export type WatchAds = (token: string, adIds: string[]) => Promise<Map<string, VideoFrames>>;

export function chromeWatcher(opts: { executablePath?: string } = {}): WatchAds {
  return async (token, adIds) => {
    const out = new Map<string, VideoFrames>();
    const queue = adIds.filter((id) => /^\d+$/.test(id));
    if (queue.length === 0) return out;
    const until = Date.now() + ALL_MS;
    const browser: Browser = await chromium.launch(opts.executablePath ? { executablePath: opts.executablePath } : { channel: "chrome" });
    try {
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
        const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, locale: "en-US" });
        await context.route("**/*", (route) => {
          const type = route.request().resourceType();
          const url = new URL(route.request().url());
          const ok = url.protocol === "data:" || url.protocol === "blob:" || (url.protocol === "https:" && ALLOWED.test(url.hostname));
          return ok && !SKIP.includes(type) ? route.continue() : route.abort();
        });
        for (let id = queue.shift(); id && Date.now() < until; id = queue.shift()) {
          const frames = await framesOf(context, `https://www.facebook.com/ads/archive/render_ad/?id=${id}&access_token=${encodeURIComponent(token)}`);
          if (frames) out.set(id, frames);
        }
        await context.close();
      }));
    } finally {
      await browser.close();
    }
    log.info("ad videos looked at", { asked: adIds.length, opened: out.size });
    return out;
  };
}

/** The little of a web page that the functions below use; they run there, not here. */
declare const document: { querySelector(s: "video"): Video | null; body: { replaceChildren(v: Video): void } };
interface Video {
  readyState: number; duration: number; currentTime: number; muted: boolean; controls: boolean;
  style: { cssText: string };
  onseeked: (() => void) | null;
  pause(): void;
  removeAttribute(name: string): void;
}

/** Functions, not text: Meta's page refuses to run text as code. */
async function framesOf(context: BrowserContext, url: string): Promise<VideoFrames | null> {
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: PAGE_MS });
    await page.waitForFunction(() => {
      const v = document.querySelector("video");
      return !!v && v.readyState >= 1 && v.duration > 0;
    }, null, { timeout: PAGE_MS });
    // Alone on the page, so nothing of the page around it gets into the picture.
    const seconds = await page.evaluate(({ w, h }) => {
      const v = document.querySelector("video")!;
      v.muted = true;
      v.pause();
      v.controls = false;
      v.removeAttribute("poster");
      document.body.replaceChildren(v);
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
  } finally {
    await page.close().catch(() => undefined);
  }
}
