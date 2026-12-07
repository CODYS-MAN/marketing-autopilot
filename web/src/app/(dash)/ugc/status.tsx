import { UGC_STATUS_LABELS, type UgcStatus } from "@ma/core";
import { Spinner } from "@/components/spinner";

const STYLES: Record<UgcStatus, string> = {
  new: "bg-zinc-100 text-zinc-700",
  needs_dm: "bg-zinc-100 text-zinc-500",
  dm_sent: "bg-sky-50 text-sky-700",
  drafting: "bg-amber-50 text-amber-700",
  drafted: "bg-amber-100 text-amber-800",
  approved: "bg-sky-100 text-sky-800",
  sent: "bg-indigo-100 text-indigo-800",
  follow_up_1: "bg-indigo-100 text-indigo-800",
  follow_up_2: "bg-indigo-100 text-indigo-800",
  replied: "bg-emerald-100 text-emerald-800",
  negotiating: "bg-emerald-100 text-emerald-800",
  hired: "bg-emerald-600 text-white",
  declined: "bg-zinc-200 text-zinc-500",
  no_reply: "bg-zinc-200 text-zinc-500",
  bounced: "bg-red-100 text-red-800",
  skipped: "bg-zinc-100 text-zinc-400",
};

export function UgcStatusBadge({ status }: { status: UgcStatus }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {status === "drafting" && <Spinner className="size-3" />}
      {UGC_STATUS_LABELS[status]}
    </span>
  );
}

export const STATUS_GROUPS: { key: string; label: string; statuses: UgcStatus[] }[] = [
  { key: "all", label: "All", statuses: [] },
  { key: "new", label: "New", statuses: ["new", "drafting"] },
  { key: "approve", label: "To approve", statuses: ["drafted"] },
  { key: "outreach", label: "In outreach", statuses: ["approved", "sent", "follow_up_1", "follow_up_2"] },
  { key: "replied", label: "Replied", statuses: ["replied", "negotiating", "hired"] },
  { key: "dm", label: "DM only", statuses: ["needs_dm", "dm_sent"] },
  { key: "closed", label: "Closed", statuses: ["declined", "no_reply", "bounced", "skipped"] },
];
