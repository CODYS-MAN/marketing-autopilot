import { type Account, type Brief, formatInAccountTz, toLocalInputValue, type Variant } from "@ma/core";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireBrand } from "@/lib/auth";
import { ApproveAllButton, VariantCard } from "./variant-card";

export default async function BriefReview({ params }: PageProps<"/review/[briefId]">) {
  const { briefId } = await params;
  const { supabase } = await requireBrand();
  const { data: brief } = await supabase.from("briefs").select("*").eq("id", briefId).maybeSingle<Brief>();
  if (!brief) notFound();
  const { data: variants } = await supabase
    .from("variants")
    .select("*")
    .eq("brief_id", briefId)
    .order("locale")
    .returns<Variant[]>();
  const { data: accounts } = await supabase.from("accounts").select("*").in("id", brief.target_account_ids).returns<Account[]>();
  const byId = new Map((accounts ?? []).map((a) => [a.id, a]));

  // Short-lived signed URLs for previews (RLS: only the owner's folder).
  const paths = brief.media.map((m) => m.path);
  const { data: signed } = paths.length
    ? await supabase.storage.from("media").createSignedUrls(paths, 3600)
    : { data: [] as { signedUrl: string }[] };
  const previews = brief.media.map((m, i) => ({ ...m, url: signed?.[i]?.signedUrl ?? "" }));

  const list = variants ?? [];
  const busy = brief.status === "generating" || list.some((v) => v.status === "draft" || v.status === "publishing");
  const pending = list.filter((v) => v.status === "pending_review").length;

  return (
    <div className="space-y-4">
      {busy && <AutoRefresh />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold">{brief.title || "Untitled brief"}</h1>
          <p className="text-sm text-zinc-500">
            {brief.media_kind} · {list.length} variant{list.length === 1 ? "" : "s"}
            {brief.status === "generating" && " · writing captions…"}
          </p>
          {brief.status === "failed" && <p className="mt-1 text-sm text-red-600">Generation failed: {brief.error}</p>}
        </div>
        {pending > 0 && <ApproveAllButton briefId={brief.id} count={pending} />}
      </div>

      <div className="card">
        <div className="flex gap-3 overflow-x-auto">
          {previews.map((m) =>
            m.kind === "video" ? (
              <video key={m.path} src={m.url} controls className="h-64 rounded bg-black" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={m.path} src={m.url} alt="" className="h-64 rounded object-cover" />
            ),
          )}
        </div>
        {brief.notes && <p className="mt-3 text-sm text-zinc-600">Notes: {brief.notes}</p>}
        {brief.master && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-zinc-500">English master</summary>
            <p className="mt-1 whitespace-pre-wrap">{brief.master.caption}</p>
            <p className="text-zinc-500">{brief.master.hashtags.map((h) => `#${h}`).join(" ")}</p>
          </details>
        )}
      </div>

      {list.length === 0 && brief.status === "generating" && (
        <div className="card text-sm text-zinc-500">Claude is writing the captions. This page refreshes on its own.</div>
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((v) => {
          const a = byId.get(v.account_id);
          const tz = a?.timezone ?? "UTC";
          return (
            <VariantCard
              key={`${v.id}-${v.updated_at}`}
              variant={v}
              handle={a?.handle ?? "?"}
              timezone={tz}
              slotInput={v.scheduled_at ? toLocalInputValue(new Date(v.scheduled_at), tz) : ""}
              slotLabel={v.scheduled_at ? formatInAccountTz(new Date(v.scheduled_at), tz) : "no slot"}
            />
          );
        })}
      </div>
    </div>
  );
}
