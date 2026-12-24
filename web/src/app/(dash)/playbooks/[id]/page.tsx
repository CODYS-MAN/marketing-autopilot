import { coveredPainPoints, noPainPointsReason, type Playbook, type VariantStatus } from "@ma/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { requireBrand } from "@/lib/auth";
import { flattenPainPoints, kitSummary, loadAudiences, loadVisualKit, scheduleLabel, TEMPLATE_LABEL } from "@/lib/playbooks";
import { PlaybookSwitch } from "../playbook-switch";
import { DeletePlaybookButton, GenerateNowButton, LookSection, SettingsForm, TemplateActions } from "./forms";

type RunBrief = {
  id: string;
  title: string;
  status: string;
  candidate_group: string | null;
  created_at: string;
  variants: { status: VariantStatus; kind: string }[];
  pain_points: { description: string } | null;
};

export default async function PlaybookPage({ params }: PageProps<"/playbooks/[id]">) {
  const { id } = await params;
  const { supabase, user, brand } = await requireBrand();
  const { data: p } = await supabase.from("playbooks").select("*").eq("id", id).maybeSingle<Playbook>();
  if (!p) notFound();
  const { data: accounts } = await supabase.from("accounts").select("id, handle, locale, status").order("created_at");
  const audiences = await loadAudiences(supabase, brand.id);
  const kit = kitSummary(await loadVisualKit(supabase, brand));
  const covered = coveredPainPoints(p, flattenPainPoints(audiences));
  const perPainPoint = p.topic_source === "audiences";
  const { data: briefs } = await supabase
    .from("briefs")
    .select("id, title, status, candidate_group, created_at, variants(status, kind), pain_points(description)")
    .eq("playbook_id", p.id)
    .order("created_at", { ascending: false })
    .limit(40)
    .returns<RunBrief[]>();
  // Runs you started that the worker hasn't finished yet (no candidates to show for them yet).
  const { count: liveRuns } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("type", "generate_playbook_posts")
    .in("status", ["queued", "running"])
    .eq("payload->>playbook_id", p.id);

  const paths = [...p.reference_media, ...p.template_sample].map((m) => m.path);
  const { data: signed } = paths.length ? await supabase.storage.from("media").createSignedUrls(paths, 3600) : { data: [] };
  const url = (path: string) => signed?.find((s) => s.path === path)?.signedUrl ?? "";

  const runs = new Map<string, RunBrief[]>();
  // A run is decided by its carousels; a Reel can be made from a rejected one too.
  const carousels = (briefs ?? []).map((b) => ({ ...b, variants: b.variants.filter((v) => v.kind !== "reel") }));
  for (const b of carousels) {
    const key = b.candidate_group ?? b.id;
    runs.set(key, [...(runs.get(key) ?? []), b]);
  }
  const writing = (liveRuns ?? 0) > 0 || (briefs ?? []).some((b) => b.status === "generating");
  const busy = p.template_status === "building" || writing;
  const timezones = Intl.supportedValuesOf("timeZone");

  return (
    <div className="space-y-6">
      {busy && <AutoRefresh ms={5000} />}
      <datalist id="timezones">
        {timezones.map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/playbooks" className="text-sm text-zinc-500 hover:underline">
            ← Playbooks
          </Link>
          <h1 className="text-lg font-semibold">{p.name}</h1>
          <p className="text-sm text-zinc-500">
            {p.active ? `Running ${scheduleLabel(p)}` : "Paused"} · {TEMPLATE_LABEL[p.template_status]}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <PlaybookSwitch id={p.id} active={p.active} started={!!p.last_run_on} what="playbook" />
          <DeletePlaybookButton id={p.id} name={p.name} />
        </div>
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold">1. Look</h2>
        <LookSection playbook={p} userId={user.id} kit={kit}>
          {p.reference_media.length > 0 && (
            <div className="flex gap-2 overflow-x-auto">
              {p.reference_media.map((m) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={m.path} src={url(m.path)} alt="" className="h-48 rounded border border-zinc-200" />
              ))}
            </div>
          )}
        </LookSection>
      </section>

      <section className="card space-y-4">
        <h2 className="font-semibold">2. Brief and schedule</h2>
        <SettingsForm playbook={p} accounts={accounts ?? []} audiences={audiences} />
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">3. Template</h2>
        <p className="text-sm text-zinc-500">
          {p.look_source === "brand_kit"
            ? "Claude designs a slide template from your brand kit and design prompt, then renders a sample carousel and improves it."
            : "Claude studies the reference and builds a slide template, then renders a sample carousel and corrects it against the reference."}{" "}
          Approve it once; every future carousel uses it.
        </p>
        {p.template && p.template_status !== "building" && (p.template_look ?? "reference") !== p.look_source && (
          <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">
            This template was made from {p.look_source === "brand_kit" ? "the reference carousel" : "the brand kit"}. Rebuild it to use{" "}
            {p.look_source === "brand_kit" ? "the brand kit" : "the reference carousel"}; until then new posts keep this look.
          </p>
        )}
        {p.template_status === "building" && (
          <p className="text-sm text-zinc-600">
            <Working>Building… this takes a few minutes. The page refreshes on its own.</Working>
          </p>
        )}
        {p.template_error && (
          <p className={`rounded p-2 text-sm ${p.template_status === "failed" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-900"}`}>
            {p.template_error}
          </p>
        )}
        {p.template && (
          <>
            <p className="text-sm">
              <span className="font-medium">Style: </span>
              {p.template.style_summary}
            </p>
            <p className="text-xs text-zinc-500">
              Layouts: {p.template.layouts.map((l) => `${l.name} (${l.role})`).join(", ")} · {p.template.slide_count.min}–
              {p.template.slide_count.max} slides
            </p>
          </>
        )}
        {p.template_sample.length > 0 && (
          <div className="flex gap-2 overflow-x-auto">
            {p.template_sample.map((m) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={m.path} src={url(m.path)} alt="" className="h-72 rounded border border-zinc-200" />
            ))}
          </div>
        )}
        <TemplateActions playbook={p} kitReady={kit !== null} />
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">4. Runs</h2>
        <p className="text-sm text-zinc-500">
          {perPainPoint && covered.length === 0 ? (
            noPainPointsReason(p)
          ) : perPainPoint ? (
            <>
              Each run writes {p.candidates_per_run} candidate carousel{p.candidates_per_run === 1 ? "" : "s"}{" "}
              {p.topic_scope === "pain_point" ? (
                <>
                  about &ldquo;{covered[0]!.description}&rdquo; ({covered[0]!.audiences.name})
                </>
              ) : (
                <>
                  for every active pain point {p.topic_scope === "audience" ? "of the audience chosen in step 2" : "of every active audience"} (
                  {covered.length} now)
                </>
              )}
              , with captions for every account and language. Pick one per pain point in the review queue, or click &ldquo;None of
              these&rdquo;. A pain point whose candidates still wait for you is skipped.
            </>
          ) : (
            <>
              Each run writes {p.candidates_per_run} candidate carousel{p.candidates_per_run === 1 ? "" : "s"} with captions for
              every account and language. Pick one in the review queue; the others are rejected.
            </>
          )}
        </p>
        {p.last_error && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{p.last_error}</p>}
        {!p.active && (
          <p className="text-sm text-zinc-500">The playbook is paused. You can still make one set of candidates by hand.</p>
        )}
        <GenerateNowButton playbook={p} />
        {writing && (
          <p className="text-sm text-zinc-600">
            <Working>Writing candidates… they appear below and in the review queue. This page refreshes on its own.</Working>
          </p>
        )}
        {runs.size > 0 && (
          <div className="divide-y divide-zinc-100 rounded border border-zinc-200">
            {[...runs.values()].map((list) => {
              const statuses = list.flatMap((b) => b.variants.map((v) => v.status));
              const picked = list.find((b) => b.variants.some((v) => ["approved", "scheduled", "publishing", "published"].includes(v.status)));
              const label = list.some((b) => b.status === "generating")
                ? "generating…"
                : picked
                  ? `picked: ${picked.title}`
                  : statuses.includes("pending_review")
                    ? "waiting for your pick"
                    : list.some((b) => b.status === "failed")
                      ? "failed"
                      : "done";
              return (
                <div key={list[0]!.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                  <span className="w-36 text-xs text-zinc-500">{new Date(list[0]!.created_at).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    {list[0]!.pain_points && (
                      <span className="w-full text-xs text-zinc-500">Pain point: {list[0]!.pain_points.description}</span>
                    )}
                    {[...list].reverse().map((b, i) => (
                      <Link key={b.id} href={`/review/${b.id}`} className="rounded bg-zinc-100 px-2 py-0.5 hover:bg-zinc-200">
                        {i + 1}. {b.title || "Untitled"}
                      </Link>
                    ))}
                  </div>
                  <span className="text-xs text-zinc-600">{label === "generating…" ? <Working>generating…</Working> : label}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
