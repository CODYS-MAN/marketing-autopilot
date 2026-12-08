"use server";
import {
  ASSET_KINDS,
  AssetMetaSchemas,
  assetKey,
  BRAND_KIT_BUCKET,
  type BrandAsset,
  type BrandVisual,
  BrandVisualSchema,
  normalizeVisual,
} from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

export type KitResult = { ok?: true; id?: string; error?: string };

const fail = (e: unknown): KitResult => ({ error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message });

/** Colors, typography, logo rules and imagery rules: the whole object is saved at once. */
export async function saveVisual(next: BrandVisual): Promise<KitResult> {
  try {
    const { supabase, brand } = await requireBrand();
    const visual = BrandVisualSchema.parse(next);
    const { error } = await supabase.from("brands").update({ visual }).eq("id", brand.id);
    if (error) throw new Error(error.message);
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Kinds with one file per brand (per variant for the app icon): a new upload replaces the old. */
function singletonOf(kind: string, meta: Record<string, unknown>): ((a: BrandAsset) => boolean) | null {
  if (kind === "app_store_badge") return (a) => a.kind === kind;
  if (kind === "app_icon") return (a) => a.kind === kind && a.meta.variant === meta.variant;
  if (kind === "font") return (a) => a.kind === kind;
  return null;
}

const SaveAsset = z.object({
  id: z.string().uuid().optional(),
  kind: z.enum(ASSET_KINDS),
  label: z.string().trim().max(120),
  meta: z.record(z.string(), z.unknown()),
  storage_path: z.string().max(300).nullable().optional(),
  mime: z.string().max(100).nullable().optional(),
});

/** Creates or updates an asset. The browser uploads the file to Storage first and passes its path. */
export async function saveAsset(input: z.input<typeof SaveAsset>): Promise<KitResult> {
  try {
    const { supabase, brand } = await requireBrand();
    const v = SaveAsset.parse(input);
    const meta = AssetMetaSchemas[v.kind].parse(v.meta) as Record<string, unknown>;
    if (v.storage_path && !v.storage_path.startsWith(`${brand.id}/`)) throw new Error("That file belongs to another workspace.");
    const { data: existing } = await supabase.from("brand_assets").select("*").eq("brand_id", brand.id).returns<BrandAsset[]>();
    const all = existing ?? [];
    const label = v.label || (v.kind === "app_store_badge" ? "App Store badge" : v.kind === "app_icon" ? `App icon ${String(meta.variant)}` : v.kind);

    if (v.id) {
      const current = all.find((a) => a.id === v.id);
      if (!current) throw new Error("Asset not found.");
      const patch: Record<string, unknown> = { label, meta };
      if (v.storage_path) Object.assign(patch, { storage_path: v.storage_path, mime: v.mime ?? null });
      const { error } = await supabase.from("brand_assets").update(patch).eq("id", v.id).eq("brand_id", brand.id);
      if (error) throw new Error(error.message);
      // A replaced file is no longer used.
      if (v.storage_path && current.storage_path && current.storage_path !== v.storage_path) {
        await supabase.storage.from(BRAND_KIT_BUCKET).remove([current.storage_path]);
      }
      refresh();
      return { ok: true, id: v.id };
    }

    if (v.kind !== "template" && !v.storage_path) throw new Error("Upload a file first.");
    const replaced = all.filter(singletonOf(v.kind, meta) ?? (() => false));
    const key = assetKey(v.kind, v.kind === "app_icon" ? String(meta.variant) : label, all.filter((a) => !replaced.includes(a)).map((a) => a.key));
    const sort = all.filter((a) => a.kind === v.kind).length;
    if (replaced.length) {
      await supabase.from("brand_assets").delete().in("id", replaced.map((a) => a.id));
      const paths = replaced.map((a) => a.storage_path).filter((p): p is string => !!p);
      if (paths.length) await supabase.storage.from(BRAND_KIT_BUCKET).remove(paths);
    }
    const { data, error } = await supabase
      .from("brand_assets")
      .insert({ brand_id: brand.id, kind: v.kind, key: replaced[0]?.key ?? key, label, meta, storage_path: v.storage_path ?? null, mime: v.mime ?? null, sort })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    await supabase.from("audit_log").insert({ action: "brand_asset_added", entity: "brand_asset", entity_id: data.id, data: { kind: v.kind } });
    refresh();
    return { ok: true, id: data.id };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteAsset(id: string): Promise<KitResult> {
  try {
    const { supabase, brand } = await requireBrand();
    z.string().uuid().parse(id);
    const { data } = await supabase.from("brand_assets").delete().eq("id", id).eq("brand_id", brand.id).select("storage_path, kind");
    const row = data?.[0] as { storage_path: string | null; kind: string } | undefined;
    if (row?.storage_path) await supabase.storage.from(BRAND_KIT_BUCKET).remove([row.storage_path]);
    const visual = normalizeVisual(brand.visual);
    if (visual.typography.font_asset_id === id) {
      await supabase.from("brands").update({ visual: { ...visual, typography: { ...visual.typography, font_asset_id: null } } }).eq("id", brand.id);
    }
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
