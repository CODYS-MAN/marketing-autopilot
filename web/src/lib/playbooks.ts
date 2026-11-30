import type { Playbook } from "@ma/core";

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
