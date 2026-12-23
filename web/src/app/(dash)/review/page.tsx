import { type Brief, isInTikTokInbox, type VariantStatus } from "@ma/core";
import Link from "next/link";
import { requireBrand } from "@/lib/auth";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";

export default async function ReviewIndex() {
  const { supabase } = await requireBrand();
  const { data: briefs } = await supabase
    .from("briefs")
    .select("id, title, media_kind, status, error, created_at, candidate_group, reel_status, variants(status, draft_sent_at), pain_points(description, audiences(name))")
    .order("created_at", { ascending: false })
    .limit(100)
    .returns<
      (Pick<Brief, "id" | "title" | "media_kind" | "status" | "error" | "created_at" | "candidate_group" | "reel_status"> & {
        variants: { status: VariantStatus; draft_sent_at: string | null }[];
        pain_points: { description: string; audiences: { name: string } | null } | null;
      })[]
    >();

  const list = briefs ?? [];
  const making = (b: (typeof list)[number]) => b.reel_status === "making" && b.status === "ready";
  const busy = list.some((b) => b.status === "generating" || making(b) || b.variants.some((v) => v.status === "draft" || (v.status === "publishing" && !isInTikTokInbox(v))));
  return (
    <div className="space-y-4">
      {busy && <AutoRefresh />}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Review queue</h1>
          <p className="text-sm text-zinc-500">Nothing is published until you approve it.</p>
        </div>
        <Link className="btn-primary" href="/upload">New upload</Link>
      </div>
      {list.length === 0 && <div className="card text-sm text-zinc-500">No briefs yet. Upload media to get captions.</div>}
      <div className="card divide-y divide-zinc-100 p-0">
        {list.map((b) => {
          const count = (s: VariantStatus) => b.variants.filter((v) => v.status === s).length;
          const pending = count("pending_review");
          const inbox = b.variants.filter(isInTikTokInbox).length;
          return (
            <Link key={b.id} href={`/review/${b.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-zinc-50">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{b.title || "Untitled"}</div>
                <div className="text-xs text-zinc-500">
                  {b.candidate_group ? "playbook candidate" : b.media_kind}
                  {b.reel_status === "ready" && " + Reel"} · {new Date(b.created_at).toISOString().slice(0, 16).replace("T", " ")} UTC
                </div>
                {b.pain_points && (
                  <div className="truncate text-xs text-zinc-600">
                    {b.pain_points.audiences?.name ?? "Audience"}: {b.pain_points.description}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap justify-end gap-2 text-xs">
                {b.status === "generating" && (
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5">
                    <Working>generating…</Working>
                  </span>
                )}
                {making(b) && (
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5">
                    <Working>making the Reel…</Working>
                  </span>
                )}
                {b.status === "failed" && <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">failed</span>}
                {pending > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">{pending} to review</span>}
                {count("scheduled") > 0 && <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-indigo-800">{count("scheduled")} scheduled</span>}
                {inbox > 0 && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-violet-800">{inbox} in TikTok inbox</span>}
                {count("published") > 0 && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">{count("published")} published</span>}
                {count("failed") > 0 && <span className="rounded-full bg-red-100 px-2 py-0.5 text-red-800">{count("failed")} failed</span>}
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
