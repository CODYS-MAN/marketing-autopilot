import type { Playbook } from "@ma/core";
import type { createClient } from "./supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Active pain points of active audiences in a workspace: what a pain-point run writes for. */
export async function activePainPointCount(supabase: Supabase, brandId: string): Promise<number> {
  const { count } = await supabase
    .from("pain_points")
    .select("id, audiences!inner(active)", { count: "exact", head: true })
    .eq("brand_id", brandId)
    .eq("active", true)
    .eq("audiences.active", true);
  return count ?? 0;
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
