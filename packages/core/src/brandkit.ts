import { z } from "zod";
import type { SlideIssue } from "./playbook";

/**
 * The visual brand kit: real assets (logo, app icon, store badge, screenshots, mockups, icons,
 * references, slide templates, a font file) plus colors, typography and rules. Claude builds
 * slides only from these: it places uploaded files with {{asset:key}} and screenshot fields, and
 * never draws logos, app UI or store badges itself.
 *
 * Files live in the private `brand-kit` bucket under "<brand id>/…"; rows in brand_assets carry a
 * stable `key` (what templates reference) and free-text descriptions Claude chooses by.
 */

// ---------------------------------------------------------------------------------------------
// Colors, typography, rules (brands.visual)
// ---------------------------------------------------------------------------------------------

export const COLOR_ROLES = ["Primary", "Secondary", "Accent", "Text", "Background", "Surface"] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Use a 6-digit HEX like #F97E34").transform((s) => s.toUpperCase());
const Id = z.string().min(1).max(40);

export const BrandColorSchema = z.object({
  id: Id,
  name: z.string().trim().min(1, "Name the color").max(60),
  hex: Hex,
  role: z.enum(COLOR_ROLES),
});
export type BrandColor = z.infer<typeof BrandColorSchema>;

export const TextStyleSchema = z.object({
  id: Id,
  role: z.string().trim().min(1, "Name the text style").max(40),
  sample: z.string().trim().min(1, "Add sample text").max(120),
  size: z.coerce.number().min(8).max(400),
  weight: z.enum(["300", "400", "500", "600", "700", "800", "900"]),
  tracking: z.coerce.number().min(-20).max(50),
  lineHeight: z.coerce.number().min(0.7).max(3),
});
export type TextStyle = z.infer<typeof TextStyleSchema>;

const Rule = z.string().trim().min(1).max(200);

export const BrandVisualSchema = z.object({
  logo: z.object({ required: z.boolean(), rules: z.array(Rule).max(30) }),
  colors: z.array(BrandColorSchema).max(30),
  typography: z.object({
    family: z.string().trim().max(80).regex(/^[A-Za-z0-9 \-]*$/, "Use the font's family name, e.g. Inter"),
    font_asset_id: z.string().uuid().nullable(),
    styles: z.array(TextStyleSchema).max(20),
  }),
  imagery: z.object({ allowed: z.array(Rule).max(40), notAllowed: z.array(Rule).max(40) }),
});
export type BrandVisual = z.infer<typeof BrandVisualSchema>;

export const EMPTY_VISUAL: BrandVisual = {
  logo: { required: false, rules: [] },
  colors: [],
  typography: { family: "", font_asset_id: null, styles: [] },
  imagery: { allowed: [], notAllowed: [] },
};

/** brands.visual as stored (possibly partial or from an older version) → a complete kit. */
export function normalizeVisual(v: unknown): BrandVisual {
  const o = (v && typeof v === "object" ? v : {}) as Partial<BrandVisual>;
  const parsed = BrandVisualSchema.safeParse({
    logo: { ...EMPTY_VISUAL.logo, ...(o.logo ?? {}) },
    colors: o.colors ?? [],
    typography: { ...EMPTY_VISUAL.typography, ...(o.typography ?? {}) },
    imagery: { ...EMPTY_VISUAL.imagery, ...(o.imagery ?? {}) },
  });
  return parsed.success ? parsed.data : EMPTY_VISUAL;
}

// ---------------------------------------------------------------------------------------------
// Assets (brand_assets)
// ---------------------------------------------------------------------------------------------

export const ASSET_KINDS = ["logo", "app_icon", "app_store_badge", "font", "screenshot", "mockup", "reference", "template", "icon"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** Kinds a template may place with {{asset:key}}. Screenshots go through screenshot fields instead. */
export const PLACEABLE_KINDS: readonly AssetKind[] = ["logo", "app_icon", "app_store_badge", "mockup", "icon"];

export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;
export const FONT_EXTENSIONS = ["woff2", "woff", "ttf", "otf"] as const;
export const BRAND_KIT_BUCKET = "brand-kit";
export const BRAND_KIT_MAX_BYTES = 20 * 1024 * 1024;

export const SCREENSHOT_CATEGORIES = ["Lock screen", "Deck", "Card", "Stats", "Onboarding", "Paywall"] as const;

const Text = (max: number) => z.string().trim().max(max).default("");

/** Per-kind details, validated by the server. Descriptions are what Claude picks assets by. */
export const AssetMetaSchemas = {
  logo: z.object({ useOn: z.string().trim().min(1, "Say where to use this variant").max(300), bg: Hex.default("#FFFFFF") }),
  app_icon: z.object({ variant: z.enum(["rounded", "square"]) }),
  app_store_badge: z.object({}),
  font: z.object({ family: Text(80) }),
  screenshot: z.object({
    description: z.string().trim().min(1, "Describe what the screen shows").max(1000),
    useWhen: Text(300),
    avoidWhen: Text(300),
    category: Text(60),
    locale: Text(20),
    theme: z.enum(["Light", "Dark"]).default("Light"),
    version: Text(20),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
    outdated: z.boolean().default(false),
  }),
  mockup: z.object({ use: z.string().trim().min(1, "Say when to use this mockup").max(300) }),
  reference: z.object({ type: z.enum(["match", "avoid"]), note: z.string().trim().min(1, "Say why").max(500) }),
  template: z.object({ slots: z.string().trim().min(1, "List the slots").max(300) }),
  icon: z.object({}),
} satisfies Record<AssetKind, z.ZodType>;

export interface BrandAsset {
  id: string;
  brand_id: string;
  kind: AssetKind;
  /** Stable name templates use: {{asset:<key>}}. */
  key: string;
  label: string;
  storage_path: string | null;
  mime: string | null;
  meta: Record<string, unknown>;
  sort: number;
  created_at: string;
}

type Meta<K extends AssetKind> = z.infer<(typeof AssetMetaSchemas)[K]>;
export function metaOf<K extends AssetKind>(a: BrandAsset, kind: K): Partial<Meta<K>> {
  return a.kind === kind ? (a.meta as Partial<Meta<K>>) : {};
}

export function isOutdated(a: BrandAsset): boolean {
  return a.kind === "screenshot" && a.meta.outdated === true;
}

/** "Full · light" → "logo-full-light" (unique among `taken`). */
export function assetKey(kind: AssetKind, label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    `${kind.replace(/_/g, "-")}-${label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")}`
      .replace(/-+$/, "")
      .slice(0, 48) || kind;
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
  return key;
}

// ---------------------------------------------------------------------------------------------
// Contrast (WCAG 2)
// ---------------------------------------------------------------------------------------------

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255]
    .map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export type ContrastLevel = "all" | "large" | "decor";
export const CONTRAST_LABELS: Record<ContrastLevel, string> = {
  all: "All text",
  large: "Large text only (24px+)",
  decor: "Fails — logo/decor only",
};

export function contrastLevel(ratio: number): ContrastLevel {
  return ratio >= 4.5 ? "all" : ratio >= 3 ? "large" : "decor";
}

const FG_ROLES: readonly ColorRole[] = ["Text", "Accent", "Primary", "Secondary", "Surface"];
const BG_ROLES: readonly ColorRole[] = ["Background", "Surface", "Primary", "Secondary"];

export interface ColorPair {
  text: BrandColor;
  background: BrandColor;
  ratio: number;
  level: ContrastLevel;
}

/** Every text/background combination the roles allow, with its contrast. */
export function colorPairs(colors: BrandColor[]): ColorPair[] {
  const out: ColorPair[] = [];
  for (const f of colors.filter((c) => FG_ROLES.includes(c.role))) {
    for (const b of colors.filter((c) => BG_ROLES.includes(c.role))) {
      if (f.id === b.id || f.hex.toLowerCase() === b.hex.toLowerCase()) continue;
      const ratio = contrastRatio(f.hex, b.hex);
      out.push({ text: f, background: b, ratio, level: contrastLevel(ratio) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Readiness and export
// ---------------------------------------------------------------------------------------------

export interface ReadinessItem {
  key: string;
  label: string;
  ok: boolean;
  note: string;
  section: string;
}

export function visualReadiness(v: BrandVisual, assets: BrandAsset[]): ReadinessItem[] {
  const of = (k: AssetKind) => assets.filter((a) => a.kind === k);
  const shots = of("screenshot");
  const old = shots.filter(isOutdated).length;
  const icon = of("app_icon").length > 0;
  const fonts = !!v.typography.family;
  const styles = v.typography.styles.length;
  const n = (k: AssetKind) => of(k).length;
  return [
    { key: "logo", label: "Logo", ok: n("logo") > 0, note: n("logo") ? `${n("logo")} variant${n("logo") === 1 ? "" : "s"}` : "Empty", section: "logo" },
    { key: "app_icon", label: "App icon", ok: icon, note: icon ? "" : "Empty", section: "icon" },
    { key: "badge", label: "App Store badge", ok: n("app_store_badge") > 0, note: n("app_store_badge") ? "" : "Empty", section: "icon" },
    { key: "colors", label: "Colors", ok: v.colors.length >= 2, note: !v.colors.length ? "Empty" : v.colors.length < 2 ? "Need 2+" : String(v.colors.length), section: "colors" },
    {
      key: "type",
      label: "Typography",
      ok: fonts && styles > 0,
      note: !fonts && !styles ? "Empty" : !fonts ? "No font" : !styles ? "No styles" : `${styles} style${styles === 1 ? "" : "s"}`,
      section: "type",
    },
    { key: "screenshots", label: "Screenshots", ok: shots.length > 0 && old === 0, note: !shots.length ? "Empty" : old ? `${old} outdated` : String(shots.length), section: "shots" },
    { key: "mockups", label: "Mockups", ok: n("mockup") > 0, note: n("mockup") ? String(n("mockup")) : "Empty", section: "mockups" },
    { key: "references", label: "References", ok: n("reference") > 0, note: n("reference") ? String(n("reference")) : "Empty", section: "refs" },
    { key: "templates", label: "Templates", ok: n("template") > 0, note: n("template") ? String(n("template")) : "Empty", section: "templates" },
  ];
}

const fileName = (a: BrandAsset) => a.storage_path?.split("/").pop() ?? null;

/** What the generator receives (also shown as "Export JSON"). Outdated screenshots are left out. */
export function brandKitPayload(v: BrandVisual, assets: BrandAsset[]) {
  const of = (k: AssetKind) => assets.filter((a) => a.kind === k);
  const base = (a: BrandAsset) => ({ key: a.key, name: a.label, file: fileName(a) });
  return {
    logo: { required: v.logo.required, rules: v.logo.rules, variants: of("logo").map((a) => ({ ...base(a), ...a.meta })) },
    appIcon: {
      rounded: of("app_icon").filter((a) => a.meta.variant === "rounded").map(base)[0] ?? null,
      square: of("app_icon").filter((a) => a.meta.variant === "square").map(base)[0] ?? null,
      appStoreBadge: of("app_store_badge").map(base)[0] ?? null,
    },
    colors: v.colors.map(({ name, hex, role }) => ({ name, hex, role })),
    colorPairs: colorPairs(v.colors).map((p) => ({ text: p.text.name, background: p.background.name, contrast: Math.round(p.ratio * 100) / 100, use: CONTRAST_LABELS[p.level] })),
    typography: {
      family: v.typography.family,
      fontFile: assets.find((a) => a.id === v.typography.font_asset_id)?.label ?? null,
      styles: v.typography.styles.map(({ id: _id, ...s }) => s),
    },
    screenshots: of("screenshot").filter((a) => !isOutdated(a)).map((a) => ({ ...base(a), ...a.meta })),
    excludedOutdated: of("screenshot").filter(isOutdated).map((a) => a.key),
    mockups: of("mockup").map((a) => ({ ...base(a), ...a.meta })),
    references: of("reference").map((a) => ({ ...base(a), ...a.meta })),
    templates: of("template").map((a) => ({ ...base(a), ...a.meta })),
    icons: of("icon").map(base),
    imagery: v.imagery,
  };
}

// ---------------------------------------------------------------------------------------------
// For Claude: the kit as prompt text, and checks on what it builds
// ---------------------------------------------------------------------------------------------

export interface KitForPrompt {
  visual: BrandVisual;
  assets: BrandAsset[];
}

const attr = (s: unknown) => String(s ?? "").replace(/"/g, "'").replace(/[<>]/g, "");

/** Keys of screenshots Claude may put into screenshot fields. */
export function usableScreenshotKeys(kit: KitForPrompt): string[] {
  return kit.assets.filter((a) => a.kind === "screenshot" && a.storage_path && !isOutdated(a)).map((a) => a.key);
}

export function placeableAssetKeys(kit: KitForPrompt): string[] {
  return kit.assets.filter((a) => PLACEABLE_KINDS.includes(a.kind) && a.storage_path).map((a) => a.key);
}

export function hasVisualKit(kit: KitForPrompt | null | undefined): kit is KitForPrompt {
  return !!kit && (kit.assets.length > 0 || kit.visual.colors.length > 0 || !!kit.visual.typography.family);
}

/** The kit as a prompt block: what exists, how to reference it, and the rules. */
export function visualKitPrompt(kit: KitForPrompt): string {
  const v = kit.visual;
  const of = (k: AssetKind) => kit.assets.filter((a) => a.kind === k && (a.storage_path || k === "template"));
  const lines: string[] = [];
  const logos = of("logo");
  if (logos.length) {
    lines.push(`<logos required_on_every_slide="${v.logo.required}">`);
    for (const a of logos) lines.push(`<asset key="${a.key}" name="${attr(a.label)}" use_on="${attr(a.meta.useOn)}" />`);
    if (v.logo.rules.length) lines.push(`Placement rules: ${v.logo.rules.join("; ")}`);
    lines.push(`</logos>`);
  }
  const icons = [...of("app_icon"), ...of("app_store_badge")];
  if (icons.length) {
    lines.push(`<app_icon_and_badge>`);
    for (const a of icons) lines.push(`<asset key="${a.key}" kind="${a.kind === "app_store_badge" ? "official App Store badge" : `app icon (${attr(a.meta.variant)})`}" />`);
    lines.push(`</app_icon_and_badge>`);
  }
  const mockups = of("mockup");
  if (mockups.length) {
    lines.push(`<device_mockups note="PNG frames with a transparent screen: put a screenshot <img> underneath, sized and positioned to the screen area">`);
    for (const a of mockups) lines.push(`<asset key="${a.key}" name="${attr(a.label)}" use_when="${attr(a.meta.use)}" />`);
    lines.push(`</device_mockups>`);
  }
  const icn = of("icon");
  if (icn.length) lines.push(`<icons>${icn.map((a) => `<asset key="${a.key}" name="${attr(a.label)}" />`).join("")}</icons>`);
  const shots = of("screenshot").filter((a) => !isOutdated(a));
  if (shots.length) {
    lines.push(`<screenshots note="real app screens; choose by description">`);
    for (const a of shots) {
      const m = a.meta;
      lines.push(
        `<screenshot key="${a.key}" name="${attr(a.label)}" category="${attr(m.category)}" locale="${attr(m.locale)}" theme="${attr(m.theme)}"${m.useWhen ? ` use_when="${attr(m.useWhen)}"` : ""}${m.avoidWhen ? ` avoid_when="${attr(m.avoidWhen)}"` : ""}>${attr(m.description)}</screenshot>`,
      );
    }
    lines.push(`</screenshots>`);
  }
  if (v.colors.length) {
    lines.push(`<colors>${v.colors.map((c) => `\n- ${c.name} ${c.hex} (${c.role})`).join("")}`);
    const pairs = colorPairs(v.colors);
    if (pairs.length) {
      lines.push(`Text/background pairs:${pairs.map((p) => `\n- ${p.text.hex} on ${p.background.hex}: ${p.ratio.toFixed(1)}:1, ${CONTRAST_LABELS[p.level]}`).join("")}`);
    }
    lines.push(`</colors>`);
  }
  const t = v.typography;
  if (t.family || t.styles.length) {
    lines.push(`<typography family="${attr(t.family) || "(not set)"}">`);
    for (const s of t.styles) lines.push(`- ${s.role}: ${s.size}px, weight ${s.weight}, letter-spacing ${s.tracking / 100}em, line-height ${s.lineHeight} (e.g. "${attr(s.sample)}")`);
    lines.push(`</typography>`);
  }
  const tpl = of("template");
  if (tpl.length) lines.push(`<our_slide_layouts>${tpl.map((a) => `\n- ${attr(a.label)}: slots ${attr(a.meta.slots)}`).join("")}\n</our_slide_layouts>`);
  if (v.imagery.allowed.length || v.imagery.notAllowed.length) {
    lines.push(`<imagery>\nAllowed: ${v.imagery.allowed.join("; ") || "(not specified)"}\nNot allowed: ${v.imagery.notAllowed.join("; ") || "(not specified)"}\n</imagery>`);
  }
  const refs = of("reference");
  if (refs.length) lines.push(`<reference_notes>${refs.map((a) => `\n- ${a.meta.type === "avoid" ? "AVOID" : "MATCH"} "${attr(a.label)}": ${attr(a.meta.note)}`).join("")}\n</reference_notes>`);
  return `<brand_kit>\n${lines.join("\n")}\n</brand_kit>`;
}

export const VISUAL_KIT_RULES = `<brand_kit_rules>
- Build every slide from the brand kit. Use only its assets; pick each one by its description, "use on" or "use when".
- Place a logo, app icon, App Store badge, mockup or icon only as <img src="{{asset:KEY}}" alt="…"> with a key listed in the kit. Never draw, trace or imitate a logo, the app's UI or a store badge in CSS, SVG or text.
- App screens: give the layout a field with kind "screenshot" and use it only as <img src="{{field_name}}" …>. Whoever writes the slides puts a screenshot key into that field. Outdated screenshots are not listed and must not be used.
- Colors: use only the kit's colors (exact HEX, or the same HEX with transparency). Text on a background must be a pair marked "All text", or "Large text only" for text 24px and larger.
- Typography: use the kit's font family and text styles for sizes, weights, letter-spacing and line-height.
- If the logo is required on every slide, every layout includes a logo, following the placement rules.
- Match the "MATCH" references; never repeat what the "AVOID" references do.
</brand_kit_rules>`;

const COLOR_RE = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi;

/** Colors in a template's CSS/HTML that aren't kit colors (same RGB with any alpha counts as the kit color). */
export function offPaletteColors(text: string, palette: string[]): string[] {
  const allowed = new Set(palette.map((h) => h.slice(1, 7).toUpperCase()));
  const bad = new Set<string>();
  for (const m of text.matchAll(COLOR_RE)) {
    let rgb: string;
    if (m[1]) {
      const h = m[1].length <= 4 ? [...m[1].slice(0, 3)].map((c) => c + c).join("") : m[1].slice(0, 6);
      rgb = h.toUpperCase();
    } else {
      rgb = [m[2], m[3], m[4]].map((x) => Number(x).toString(16).padStart(2, "0")).join("").toUpperCase();
    }
    if (!allowed.has(rgb)) bad.add(m[0].startsWith("#") ? m[0] : `rgb(${m[2]}, ${m[3]}, ${m[4]})`);
  }
  return [...bad];
}

const ASSET_REF = /\{\{\s*asset:([a-z0-9-]+)\s*\}\}/g;

export function assetKeysIn(html: string): string[] {
  return [...new Set([...html.matchAll(ASSET_REF)].map((m) => m[1]!))];
}

/** Problems with how a template uses the kit (fed back to Claude). */
export function kitTemplateIssues(
  t: { css: string; layouts: { name: string; html: string; fields: { name: string; kind?: string }[] }[] },
  kit: KitForPrompt,
): SlideIssue[] {
  const issues: SlideIssue[] = [];
  const add = (message: string) => issues.push({ code: "brand_kit", message });
  const placeable = new Set(placeableAssetKeys(kit));
  const logos = new Set(kit.assets.filter((a) => a.kind === "logo" && a.storage_path).map((a) => a.key));
  for (const l of t.layouts) {
    for (const key of assetKeysIn(l.html)) {
      if (!placeable.has(key)) add(`Layout "${l.name}": {{asset:${key}}} isn't in the brand kit; use one of ${[...placeable].join(", ") || "(none)"}.`);
    }
    for (const f of l.fields) {
      if (f.kind === "screenshot" && !new RegExp(`src="\\{\\{\\s*${f.name}\\s*\\}\\}"`).test(l.html)) {
        add(`Layout "${l.name}": screenshot field "${f.name}" must be used as <img src="{{${f.name}}}">.`);
      }
    }
    if (kit.visual.logo.required && logos.size > 0 && !assetKeysIn(l.html).some((k) => logos.has(k))) {
      add(`Layout "${l.name}": the logo is required on every slide; add <img src="{{asset:KEY}}"> with one of ${[...logos].join(", ")}.`);
    }
  }
  if (kit.visual.colors.length >= 2) {
    const off = offPaletteColors(`${t.css}\n${t.layouts.map((l) => l.html).join("\n")}`, kit.visual.colors.map((c) => c.hex));
    if (off.length) add(`Colors outside the brand palette: ${off.slice(0, 12).join(", ")}. Use only ${kit.visual.colors.map((c) => c.hex).join(", ")} (alpha variants allowed).`);
  }
  return issues;
}

/** @font-face for an uploaded font file (as a data URL), so slides render in the brand font. */
export function fontFaceCss(family: string, dataUrl: string, ext: string): string {
  const format = ext === "woff2" ? "woff2" : ext === "woff" ? "woff" : ext === "otf" ? "opentype" : "truetype";
  return `@font-face { font-family: "${family.replace(/["\\]/g, "")}"; src: url("${dataUrl}") format("${format}"); font-weight: 100 900; font-display: block; }`;
}
