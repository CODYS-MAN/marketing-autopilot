import { toCsv, UGC_CSV_COLUMNS, UGC_STATUS_LABELS, type UgcStatus } from "@ma/core";
import { requireBrand } from "@/lib/auth";

/** Every creator with its outreach state, as CSV. */
export async function GET() {
  const { supabase, brand } = await requireBrand();
  const extra = ["status", "last_sent_at", "next_action_at", "replied_at", "last_reply", "email_subject"] as const;
  const { data } = await supabase
    .from("ugc_creators")
    .select([...UGC_CSV_COLUMNS, ...extra].join(", "))
    .eq("brand_id", brand.id)
    .order("created_at")
    .returns<Record<string, string | number | null>[]>();
  const rows = (data ?? []).map((r) => [
    ...UGC_CSV_COLUMNS.map((c) => r[c]),
    ...extra.map((c) => (c === "status" ? UGC_STATUS_LABELS[r[c] as UgcStatus] : r[c])),
  ]);
  const csv = toCsv([[...UGC_CSV_COLUMNS, ...extra], ...rows]);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="ugc-creators-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
