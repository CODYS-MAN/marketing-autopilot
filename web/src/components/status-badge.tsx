import type { VariantStatus } from "@ma/core";
import { Spinner } from "./spinner";

const STYLES: Record<VariantStatus, string> = {
  draft: "bg-zinc-100 text-zinc-600",
  pending_review: "bg-amber-100 text-amber-800",
  approved: "bg-sky-100 text-sky-800",
  scheduled: "bg-indigo-100 text-indigo-800",
  publishing: "bg-violet-100 text-violet-800",
  published: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
  rejected: "bg-zinc-200 text-zinc-500 line-through",
};

const LABELS: Record<VariantStatus, string> = {
  draft: "generating",
  pending_review: "needs review",
  approved: "approved",
  scheduled: "scheduled",
  publishing: "publishing",
  published: "published",
  failed: "failed",
  rejected: "rejected",
};

/** `inInbox`: a TikTok draft was sent and a person still has to post it, so nothing is running. */
export function StatusBadge({ status, inInbox = false }: { status: VariantStatus; inInbox?: boolean }) {
  const working = status === "draft" || (status === "publishing" && !inInbox);
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {working && <Spinner className="size-3" />}
      {inInbox ? "in TikTok inbox" : LABELS[status]}
    </span>
  );
}
