import {
  assetKeysIn,
  BRAND_KIT_BUCKET,
  type BrandAsset,
  type CarouselTemplate,
  fontFaceCss,
  isScreenshotField,
  type KitForPrompt,
  normalizeVisual,
  type Slide,
} from "@ma/core";
import { imageBlock } from "../claude";
import type { Db } from "../db";
import { log } from "../log";
import type { ImageRef } from "./designer";

/** The brand's visual kit: colors, typography and rules from brands.visual, plus its assets. */
export async function loadKit(db: Db, brandId: string, visual: unknown): Promise<KitForPrompt> {
  const { data, error } = await db.from("brand_assets").select("*").eq("brand_id", brandId).order("sort").order("created_at");
  if (error) throw new Error(`load brand kit: ${error.message}`);
  return { visual: normalizeVisual(visual), assets: (data ?? []) as BrandAsset[] };
}

async function download(db: Db, a: BrandAsset): Promise<Buffer | null> {
  if (!a.storage_path) return null;
  const { data, error } = await db.storage.from(BRAND_KIT_BUCKET).download(a.storage_path);
  if (error || !data) {
    log.warn("brand kit file missing", { asset: a.key, error: error?.message });
    return null;
  }
  return Buffer.from(await data.arrayBuffer());
}

const CLAUDE_IMAGES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_KIT_IMAGES = 12;

/** Images Claude should look at while designing: references (match/avoid), logos, our layouts. */
export async function kitImagesForClaude(db: Db, kit: KitForPrompt): Promise<ImageRef[]> {
  const pick = [
    ...kit.assets.filter((a) => a.kind === "reference"),
    ...kit.assets.filter((a) => a.kind === "logo"),
    ...kit.assets.filter((a) => a.kind === "template"),
    ...kit.assets.filter((a) => a.kind === "mockup"),
  ].filter((a) => a.storage_path && CLAUDE_IMAGES.has(a.mime ?? ""));
  const out: ImageRef[] = [];
  for (const a of pick.slice(0, MAX_KIT_IMAGES)) {
    const buf = await download(db, a);
    if (!buf || buf.length > 4_500_000) continue;
    const m = a.meta as Record<string, string>;
    const label =
      a.kind === "reference"
        ? `Brand-kit reference (${m.type === "avoid" ? "AVOID this" : "MATCH this"}): ${m.note ?? ""}`
        : a.kind === "logo"
          ? `Brand-kit logo {{asset:${a.key}}} "${a.label}" — use on: ${m.useOn ?? ""}`
          : a.kind === "mockup"
            ? `Brand-kit mockup {{asset:${a.key}}} "${a.label}" — use when: ${m.use ?? ""}`
            : `One of our slide layouts, "${a.label}" — slots: ${m.slots ?? ""}`;
    out.push({ label, block: imageBlock(a.mime as "image/png", buf) });
  }
  return out;
}

/** Data URLs for every kit file these slides need, plus @font-face for an uploaded brand font the template uses. */
export async function kitRenderContext(
  db: Db,
  kit: KitForPrompt | null,
  template: CarouselTemplate,
  carousels: Slide[][],
): Promise<{ assets: Record<string, string>; extraCss: string }> {
  if (!kit) return { assets: {}, extraCss: "" };
  const keys = new Set(template.layouts.flatMap((l) => assetKeysIn(l.html)));
  const shotFields = new Map(template.layouts.map((l) => [l.name, new Set(l.fields.filter(isScreenshotField).map((f) => f.name))]));
  for (const slides of carousels) {
    for (const s of slides) for (const f of s.fields) if (shotFields.get(s.layout)?.has(f.name) && f.value.trim()) keys.add(f.value.trim());
  }
  const assets: Record<string, string> = {};
  for (const a of kit.assets.filter((x) => keys.has(x.key))) {
    const buf = await download(db, a);
    if (buf) assets[a.key] = `data:${a.mime ?? "image/png"};base64,${buf.toString("base64")}`;
  }
  let extraCss = "";
  const font = kit.assets.find((a) => a.id === kit.visual.typography.font_asset_id && a.kind === "font");
  // Font files run to several MB, so load it only for a template that names the family.
  const family = kit.visual.typography.family.toLowerCase();
  if (font && family && [template.css, ...template.layouts.map((l) => l.html)].some((t) => t.toLowerCase().includes(family))) {
    const buf = await download(db, font);
    const ext = font.storage_path?.split(".").pop()?.toLowerCase() ?? "ttf";
    if (buf) extraCss = fontFaceCss(kit.visual.typography.family, `data:font/${ext};base64,${buf.toString("base64")}`, ext);
  }
  return { assets, extraCss };
}
