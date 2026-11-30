import { SLIDE_HEIGHT, SLIDE_WIDTH } from "@ma/core";
import { type Browser, chromium } from "playwright-core";
import { log } from "../log";

export interface RenderedSlide {
  jpeg: Buffer;
  /** Fields whose text still overflows its box after shrinking (empty = fits). */
  overflow: string[];
}

export interface SlideRenderer {
  render(documents: string[]): Promise<RenderedSlide[]>;
  close(): Promise<void>;
}

/** Hosts a rendered slide may load: Google Fonts only. Everything else (images, trackers) is blocked. */
const ALLOWED_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

/**
 * Runs inside the page: for every [data-field] span, shrink its box's font size in steps
 * until the text fits (down to 70%), then report fields that still overflow the box or the slide.
 */
const FIT_SCRIPT = `(() => {
  const W = ${SLIDE_WIDTH}, H = ${SLIDE_HEIGHT};
  const overflowing = (box, span) => {
    const r = span.getBoundingClientRect();
    const outside = r.right > W + 1 || r.bottom > H + 1 || r.left < -1 || r.top < -1;
    const clipped = box.scrollHeight > box.clientHeight + 2 || box.scrollWidth > box.clientWidth + 2;
    return outside || clipped;
  };
  const bad = [];
  for (const span of document.querySelectorAll("[data-field]")) {
    const box = span.parentElement || span;
    const base = parseFloat(getComputedStyle(box).fontSize) || 16;
    let scale = 1;
    while (overflowing(box, span) && scale > 0.7) {
      scale -= 0.05;
      box.style.fontSize = (base * scale) + "px";
    }
    if (overflowing(box, span)) bad.push(span.getAttribute("data-field"));
  }
  return bad;
})()`;

/** Renders slide documents to 1080×1350 JPEGs with the locally installed Chrome (or CHROME_PATH). */
export class ChromeSlideRenderer implements SlideRenderer {
  private browser: Promise<Browser> | null = null;

  constructor(private readonly opts: { executablePath?: string } = {}) {}

  private getBrowser(): Promise<Browser> {
    this.browser ??= chromium
      .launch(this.opts.executablePath ? { executablePath: this.opts.executablePath } : { channel: "chrome" })
      .then((b) => {
        b.on("disconnected", () => {
          this.browser = null;
        });
        log.info("slide renderer: browser started");
        return b;
      })
      .catch((e: unknown) => {
        this.browser = null;
        throw e;
      });
    return this.browser;
  }

  async render(documents: string[]): Promise<RenderedSlide[]> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({
      viewport: { width: SLIDE_WIDTH, height: SLIDE_HEIGHT },
      deviceScaleFactor: 1,
      javaScriptEnabled: false,
    });
    try {
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (url.startsWith("data:") || url === "about:blank") return route.continue();
        let host = "";
        try {
          host = new URL(url).hostname;
        } catch {
          /* blocked below */
        }
        return ALLOWED_HOSTS.has(host) ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const out: RenderedSlide[] = [];
      for (const doc of documents) {
        await page.setContent(doc, { waitUntil: "networkidle", timeout: 30_000 });
        await page.evaluate("document.fonts.ready");
        const overflow = (await page.evaluate(FIT_SCRIPT)) as string[];
        const jpeg = await page.screenshot({ type: "jpeg", quality: 92, clip: { x: 0, y: 0, width: SLIDE_WIDTH, height: SLIDE_HEIGHT } });
        out.push({ jpeg, overflow });
      }
      return out;
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    if (b) await (await b).close().catch(() => {});
  }
}
