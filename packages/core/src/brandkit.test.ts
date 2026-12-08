import { describe, expect, it } from "vitest";
import {
  assetKey,
  assetKeysIn,
  type BrandAsset,
  brandKitPayload,
  colorPairs,
  contrastLevel,
  contrastRatio,
  EMPTY_VISUAL,
  fontFaceCss,
  type KitForPrompt,
  kitTemplateIssues,
  normalizeVisual,
  offPaletteColors,
  usableScreenshotKeys,
  visualKitPrompt,
  visualReadiness,
} from "./brandkit";
import { type CarouselTemplate, carouselDocuments, fillLayout, validateSlides, validateTemplate } from "./playbook";

const asset = (kind: BrandAsset["kind"], key: string, meta: Record<string, unknown> = {}, path: string | null = `b/${key}.png`): BrandAsset => ({
  id: `id-${key}`,
  brand_id: "b",
  kind,
  key,
  label: key,
  storage_path: path,
  mime: "image/png",
  meta,
  sort: 0,
  created_at: "",
});

const kit: KitForPrompt = {
  visual: {
    ...EMPTY_VISUAL,
    logo: { required: true, rules: ["top-left, min 20px"] },
    colors: [
      { id: "1", name: "Orange", hex: "#F97E34", role: "Primary" },
      { id: "2", name: "Ink", hex: "#171717", role: "Text" },
      { id: "3", name: "Paper", hex: "#FFFFFF", role: "Background" },
    ],
  },
  assets: [
    asset("logo", "logo-full-light", { useOn: "light slides", bg: "#FFFFFF" }),
    asset("mockup", "mockup-iphone", { use: "single screen" }),
    asset("screenshot", "screenshot-lock", { description: "TikTok locked", outdated: false }),
    asset("screenshot", "screenshot-old", { description: "old paywall", outdated: true }),
  ],
};

describe("colors", () => {
  it("computes WCAG contrast", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastLevel(4.5)).toBe("all");
    expect(contrastLevel(3.2)).toBe("large");
    expect(contrastLevel(2.9)).toBe("decor");
  });
  it("pairs text roles with background roles", () => {
    const pairs = colorPairs(kit.visual.colors).map((p) => `${p.text.name}/${p.background.name}/${p.level}`);
    expect(pairs).toEqual(["Orange/Paper/decor", "Ink/Orange/all", "Ink/Paper/all"]);
  });
  it("flags colors outside the palette, allowing alpha variants", () => {
    const palette = kit.visual.colors.map((c) => c.hex);
    expect(offPaletteColors("color:#f97e34; background:#F97E3480; border:rgba(23, 23, 23, .4); fill:#fff", palette)).toEqual([]);
    expect(offPaletteColors("color:#123456; background:rgb(1,2,3); x:#000", palette)).toEqual(["#123456", "rgb(1, 2, 3)", "#000"]);
  });
});

describe("assets", () => {
  it("makes stable, unique keys", () => {
    expect(assetKey("logo", "Full · light", [])).toBe("logo-full-light");
    expect(assetKey("logo", "Full · light", ["logo-full-light"])).toBe("logo-full-light-2");
    expect(assetKey("app_store_badge", "", [])).toBe("app-store-badge");
  });
  it("keeps outdated screenshots away from Claude", () => {
    expect(usableScreenshotKeys(kit)).toEqual(["screenshot-lock"]);
    const prompt = visualKitPrompt(kit);
    expect(prompt).toContain('<screenshot key="screenshot-lock"');
    expect(prompt).not.toContain("screenshot-old");
    expect(prompt).toContain('<logos required_on_every_slide="true">');
    expect(prompt).toContain("#171717 on #FFFFFF: 17.9:1, All text");
    const payload = brandKitPayload(kit.visual, kit.assets);
    expect(payload.screenshots.map((s) => s.key)).toEqual(["screenshot-lock"]);
    expect(payload.excludedOutdated).toEqual(["screenshot-old"]);
  });
  it("reports readiness", () => {
    const r = Object.fromEntries(visualReadiness(kit.visual, kit.assets).map((i) => [i.key, `${i.ok}:${i.note}`]));
    expect(r).toMatchObject({ logo: "true:1 variant", colors: "true:3", screenshots: "false:1 outdated", type: "false:Empty", mockups: "true:1" });
  });
  it("survives a missing or broken stored kit", () => {
    expect(normalizeVisual(null)).toEqual(EMPTY_VISUAL);
    expect(normalizeVisual({ colors: [{ id: "x", name: "A", hex: "nope", role: "Primary" }] })).toEqual(EMPTY_VISUAL);
    expect(normalizeVisual({ logo: { required: true } }).logo).toEqual({ required: true, rules: [] });
  });
});

const template: CarouselTemplate = {
  style_summary: "",
  fonts: [],
  css: ".slide{background:#FFFFFF;color:#171717}.hl{color:#F97E34}",
  slide_count: { min: 2, max: 3 },
  layouts: [
    { name: "tip", role: "body", description: "", html: '<img src="{{asset:logo-full-light}}"><p>{{tip}}</p>', fields: [{ name: "tip", description: "", max_chars: 80 }] },
    { name: "hook", role: "hook", description: "", html: '<img class="logo" src="{{asset:logo-full-light}}"><h1>{{headline}}</h1>', fields: [{ name: "headline", description: "", max_chars: 40 }] },
    {
      name: "cta",
      role: "cta",
      description: "",
      html: '<img src="{{asset:logo-full-light}}"><img class="frame" src="{{asset:mockup-iphone}}"><img class="screen" src="{{screen}}"><p>{{line}}</p>',
      fields: [
        { name: "line", description: "", max_chars: 40 },
        { name: "screen", description: "", max_chars: 0, kind: "screenshot" },
      ],
    },
  ],
};

describe("templates with the kit", () => {
  it("accepts kit assets and screenshot fields", () => {
    expect(validateTemplate(template)).toEqual([]);
    expect(kitTemplateIssues(template, kit)).toEqual([]);
    expect(assetKeysIn(template.layouts[2]!.html)).toEqual(["logo-full-light", "mockup-iphone"]);
  });
  it("catches unknown assets, a missing logo, misused screenshot fields and off-palette colors", () => {
    const bad = {
      css: ".slide{background:#222222}",
      layouts: [{ name: "x", html: '<img src="{{asset:logo-dark}}"><div>{{screen}}</div>', fields: [{ name: "screen", kind: "screenshot" }] }],
    };
    const messages = kitTemplateIssues(bad, kit).map((i) => i.message);
    expect(messages).toEqual([
      'Layout "x": {{asset:logo-dark}} isn\'t in the brand kit; use one of logo-full-light, mockup-iphone.',
      'Layout "x": screenshot field "screen" must be used as <img src="{{screen}}">.',
      'Layout "x": the logo is required on every slide; add <img src="{{asset:KEY}}"> with one of logo-full-light.',
      "Colors outside the brand palette: #222222. Use only #F97E34, #171717, #FFFFFF (alpha variants allowed).",
    ]);
  });
  it("checks screenshot keys in slides", () => {
    const slides = [
      { layout: "hook", fields: [{ name: "headline", value: "Earn your scroll" }] },
      { layout: "cta", fields: [{ name: "line", value: "Try it" }, { name: "screen", value: "screenshot-old" }] },
    ];
    const issues = validateSlides(template, slides, { bannedClaims: [], glossary: [], screenshots: usableScreenshotKeys(kit) });
    expect(issues.map((i) => i.message)).toEqual(['Slide 2: "screen" must be the key of one brand-kit screenshot (screenshot-lock); got "screenshot-old".']);
  });
  it("fills assets and screenshots as data URLs, and adds the brand font", () => {
    const html = fillLayout(template.layouts[2]!, { layout: "cta", fields: [{ name: "line", value: "Go" }, { name: "screen", value: "screenshot-lock" }] }, {
      index: 2,
      total: 2,
      handle: "",
      brand: "B",
      assets: { "logo-full-light": "data:image/png;base64,AAA", "mockup-iphone": "data:image/png;base64,BBB", "screenshot-lock": "data:image/png;base64,CCC" },
    });
    expect(html).toContain('<img src="data:image/png;base64,AAA">');
    expect(html).toContain('<img class="frame" src="data:image/png;base64,BBB">');
    expect(html).toContain('<img class="screen" src="data:image/png;base64,CCC">');
    const [doc] = carouselDocuments(template, [{ layout: "hook", fields: [{ name: "headline", value: "Hi" }] }], {
      handle: "",
      brand: "B",
      extraCss: fontFaceCss("Brand Sans", "data:font/woff2;base64,ZZZ", "woff2"),
    });
    expect(doc).toContain('@font-face { font-family: "Brand Sans"; src: url("data:font/woff2;base64,ZZZ") format("woff2");');
  });
});
