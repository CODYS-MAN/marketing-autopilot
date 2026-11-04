/**
 * Variant status machine.
 *
 *   draft → pending_review → approved → scheduled → publishing → published
 *                         ↘ rejected                          ↘ failed
 *
 * Nothing reaches `scheduled` / `publishing` / `published` without passing
 * through `approved`. The same table is enforced in Postgres by the
 * `variants_status_guard` trigger (supabase/migrations/…_core.sql), so keep the
 * two in sync.
 */
export const VARIANT_STATUSES = [
  "draft",
  "pending_review",
  "approved",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "rejected",
] as const;

export type VariantStatus = (typeof VARIANT_STATUSES)[number];

export const VARIANT_TRANSITIONS: Record<VariantStatus, readonly VariantStatus[]> = {
  // Worker finished (re)generating copy.
  draft: ["pending_review", "failed"],
  // Reviewer decides; `draft` = regenerate requested.
  pending_review: ["approved", "rejected", "draft", "pending_review"],
  // Approval immediately schedules; reviewer may still pull it back.
  approved: ["scheduled", "pending_review"],
  // Publisher picks it up; reviewer may unschedule.
  scheduled: ["publishing", "pending_review", "approved"],
  // Publisher outcome; `scheduled` = transient error, will retry with backoff.
  publishing: ["published", "failed", "scheduled"],
  published: [],
  // Manual retry (back into the schedule) or back to review/regenerate.
  failed: ["scheduled", "pending_review", "draft"],
  // A rejected variant can be revived by regenerating.
  rejected: ["draft", "pending_review"],
};

export function canTransition(from: VariantStatus, to: VariantStatus): boolean {
  return VARIANT_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: VariantStatus, to: VariantStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal variant status transition ${from} → ${to}`);
  }
}

/** Statuses whose scheduled_at occupies a posting slot. */
export const SLOT_HOLDING_STATUSES: readonly VariantStatus[] = [
  "draft",
  "pending_review",
  "approved",
  "scheduled",
  "publishing",
  "published",
];

/** Statuses the reviewer can still edit copy/slot for. */
export const EDITABLE_STATUSES: readonly VariantStatus[] = ["pending_review", "approved", "failed", "rejected"];
