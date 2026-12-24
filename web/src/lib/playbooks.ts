import { type Brand, type BrandAsset, hasVisualKit, isOutdated, type KitForPrompt, normalizeVisual, type Playbook } from "@ma/core";
import type { createClient } from "./supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type AudienceWithPoints = {
  id: string;
  name: string;
  active: boolean;
  pain_points: { id: string; audience_id: string; description: string; active: boolean }[];
};

/** A workspace's audiences with their pain points, paused ones included, oldest first. */
export async function loadAudiences(supabase: Supabase, brandId: string): Promise<AudienceWithPoints[]> {
  const { data, error } = await supabase
    .from("audiences")
    .select("id, name, active, pain_points(id, audience_id, description, active)")
    .eq("brand_id", brandId)
    .order("created_at")
    .order("created_at", { referencedTable: "pain_points" })
    .returns<AudienceWithPoints[]>();
  if (error) throw new Error(`load audiences: ${error.message}`);
  return data ?? [];
}

/** The same as one list of pain points, each with its audience (for coveredPainPoints). */
export function flattenPainPoints(audiences: AudienceWithPoints[]) {
  return audiences.flatMap((a) => a.pain_points.map((p) => ({ ...p, audiences: { name: a.name, active: a.active } })));
}

/** The brand kit as the worker sees it when it designs a template. */
export async function loadVisualKit(supabase: Supabase, brand: Pick<Brand, "id" | "visual">): Promise<KitForPrompt> {
  const { data, error } = await supabase.from("brand_assets").select("*").eq("brand_id", brand.id);
  if (error) throw new Error(`load brand kit: ${error.message}`);
  return { visual: normalizeVisual(brand.visual), assets: (data ?? []) as BrandAsset[] };
}

/** What a template can be designed from, e.g. "3 colors, Inter, 1 logo, 12 app screens"; null if the kit is empty. */
export function kitSummary(kit: KitForPrompt): string | null {
  if (!hasVisualKit(kit)) return null;
  const n = (count: number, one: string) => (count ? `${count} ${one}${count === 1 ? "" : "s"}` : null);
  const of = (kind: BrandAsset["kind"]) => kit.assets.filter((a) => a.kind === kind && !isOutdated(a)).length;
  const parts = [
    n(kit.visual.colors.length, "color"),
    kit.visual.typography.family ? `the font ${kit.visual.typography.family}` : null,
    n(of("logo"), "logo"),
    n(of("screenshot"), "app screen"),
    n(of("mockup"), "device mockup"),
    n(of("reference"), "reference image"),
  ].filter(Boolean);
  return parts.join(", ") || "a few files";
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function scheduleLabel(p: Pick<Playbook, "run_days" | "run_time" | "timezone">): string {
  const days = p.run_days.length === 7 ? "daily" : [...p.run_days].sort().map((d) => DAYS[d]).join(", ");
  return `${days} at ${p.run_time} (${p.timezone})`;
}

export const TEMPLATE_LABEL: Record<Playbook["template_status"], string> = {
  none: "no template yet",
  building: "building template…",
  ready: "template ready for review",
  approved: "template approved",
  failed: "template build failed",
};
