import { type Audience, coveredPainPoints, type PainPoint, type Playbook, type VariantStatus } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { deleteAudience, deletePainPoint, setAudienceActive, setPainPointActive } from "./actions";
import { AddAudienceForm, AddPainPointsForm, AudienceEditForm, PainPointEditForm } from "./forms";

type SetBrief = { id: string; pain_point_id: string; status: string; candidate_group: string | null; variants: { status: VariantStatus; kind: string }[] };

/** The newest set of candidates for a pain point that still waits for a pick, if any. */
function waitingSet(briefs: SetBrief[]): { briefId: string; generating: boolean } | null {
  const groups = new Map<string, SetBrief[]>();
  for (const b of briefs) groups.set(b.candidate_group ?? b.id, [...(groups.get(b.candidate_group ?? b.id) ?? []), b]);
  for (const list of groups.values()) {
    // The carousels are the choice; a Reel left to review doesn't reopen it.
    const statuses = list.flatMap((b) => b.variants.filter((v) => v.kind !== "reel").map((v) => v.status));
    const picked = statuses.some((s) => ["approved", "scheduled", "publishing", "published"].includes(s));
    const generating = list.some((b) => b.status === "generating") || statuses.includes("draft");
    if (!picked && (generating || statuses.includes("pending_review"))) return { briefId: list[0]!.id, generating };
  }
  return null;
}

/** Candidate briefs written for these pain points in the last two weeks. */
async function recentSets(supabase: Awaited<ReturnType<typeof requireBrand>>["supabase"], painPointIds: string[]): Promise<SetBrief[]> {
  if (painPointIds.length === 0) return [];
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data } = await supabase
    .from("briefs")
    .select("id, pain_point_id, status, candidate_group, variants(status, kind)")
    .in("pain_point_id", painPointIds)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .returns<SetBrief[]>();
  return data ?? [];
}

function ToggleButton({ action, id, active }: { action: (form: FormData) => Promise<void>; id: string; active: boolean }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <SubmitButton
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium disabled:opacity-70 ${active ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200" : "bg-zinc-200 text-zinc-600 hover:bg-zinc-300"}`}
        title={active ? "Click to pause" : "Click to activate"}
      >
        {active ? "Active" : "Paused"}
      </SubmitButton>
    </form>
  );
}

export default async function AudiencesPage() {
  const { supabase, brand } = await requireBrand();
  const { data: audiences } = await supabase.from("audiences").select("*").eq("brand_id", brand.id).order("created_at").returns<Audience[]>();
  const { data: points } = await supabase.from("pain_points").select("*").eq("brand_id", brand.id).order("created_at").returns<PainPoint[]>();
  const { data: playbooks } = await supabase
    .from("playbooks")
    .select("id, name, active, candidates_per_run, topic_scope, audience_id, pain_point_id")
    .eq("brand_id", brand.id)
    .eq("topic_source", "audiences")
    .order("created_at")
    .returns<Pick<Playbook, "id" | "name" | "active" | "candidates_per_run" | "topic_scope" | "audience_id" | "pain_point_id">[]>();
  const { count: suggested } = await supabase.from("research_suggestions").select("id", { count: "exact", head: true }).eq("brand_id", brand.id).eq("status", "new");
  const sets = await recentSets(supabase, (points ?? []).map((p) => p.id));
  const busy = sets.some((b) => b.status === "generating" || b.variants.some((v) => v.status === "draft"));

  const activeAudiences = new Set((audiences ?? []).filter((a) => a.active).map((a) => a.id));
  const inAudience = (points ?? []).map((p) => ({ ...p, audiences: { active: activeAudiences.has(p.audience_id) } }));
  const activeCount = inAudience.filter((p) => p.active && p.audiences.active).length;
  /** What a playbook covers, when that isn't everything. */
  const scopeNote = (p: NonNullable<typeof playbooks>[number]) =>
    p.topic_scope === "all" ? null : `${coveredPainPoints(p, inAudience).length} of ${activeCount} pain points`;
  const perRun = (playbooks ?? []).filter((p) => p.active).reduce((n, p) => n + coveredPainPoints(p, inAudience).length * p.candidates_per_run, 0);

  return (
    <div className="space-y-4">
      {busy && <AutoRefresh ms={5000} />}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-lg font-semibold">Audiences</h1>
          <Link href="/audiences/research" className="btn">
            Find pain points in reviews{suggested ? ` (${suggested} waiting)` : ""}
          </Link>
        </div>
        <p className="text-sm text-zinc-500">
          Who you talk to and what bothers them. A playbook whose topics come from audiences writes a set of candidate carousels
          per run for each active pain point it covers: all of them, one audience&apos;s, or a single one, as chosen in the
          playbook. You pick one per set in the review queue. A pain point whose set still waits for your pick is skipped until you pick one or click &ldquo;None of these&rdquo;.
        </p>
        <p className="mt-2 text-sm">
          <span className="font-medium">{activeCount}</span> active pain point{activeCount === 1 ? "" : "s"} ·{" "}
          {(playbooks ?? []).length === 0 ? (
            <span className="text-amber-800">
              no playbook uses them yet; open a <Link href="/playbooks" className="underline">playbook</Link> and set its topics to
              &ldquo;Audiences&rdquo;.
            </span>
          ) : (
            <>
              used by{" "}
              {(playbooks ?? []).map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ", "}
                  <Link href={`/playbooks/${p.id}`} className="underline">
                    {p.name}
                  </Link>
                  {(scopeNote(p) || !p.active) && ` (${[scopeNote(p), !p.active && "paused"].filter(Boolean).join(", ")})`}
                </span>
              ))}
              {perRun > 0 && ` · about ${perRun} candidates per run`}
            </>
          )}
        </p>
      </div>

      {(audiences ?? []).map((a) => {
        const list = (points ?? []).filter((p) => p.audience_id === a.id);
        return (
          <section key={a.id} className={`card space-y-3 ${a.active ? "" : "bg-zinc-50"}`}>
            <div className="flex flex-wrap items-start gap-3">
              <AudienceEditForm id={a.id} name={a.name} description={a.description} />
              <div className="flex items-center gap-2">
                <ToggleButton action={setAudienceActive} id={a.id} active={a.active} />
                <form action={deleteAudience}>
                  <input type="hidden" name="id" value={a.id} />
                  <SubmitButton className="btn-danger text-sm">Delete</SubmitButton>
                </form>
              </div>
            </div>
            {!a.active && <p className="text-xs text-zinc-500">Paused: none of this audience&apos;s pain points get candidates.</p>}

            <div className="divide-y divide-zinc-100 rounded border border-zinc-200">
              {list.length === 0 && <p className="px-3 py-2 text-sm text-zinc-500">No pain points yet.</p>}
              {list.map((p) => {
                const open = waitingSet(sets.filter((s) => s.pain_point_id === p.id));
                return (
                  <div key={p.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 ${p.active && a.active ? "" : "opacity-60"}`}>
                    <ToggleButton action={setPainPointActive} id={p.id} active={p.active} />
                    <PainPointEditForm id={p.id} description={p.description} />
                    {open && (
                      <Link href={`/review/${open.briefId}`} className="text-xs text-indigo-700 underline">
                        {open.generating ? <Working>writing candidates…</Working> : "candidates waiting for your pick →"}
                      </Link>
                    )}
                    <form action={deletePainPoint}>
                      <input type="hidden" name="id" value={p.id} />
                      <SubmitButton className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-red-600" title="Delete pain point">
                        Delete
                      </SubmitButton>
                    </form>
                  </div>
                );
              })}
            </div>
            <AddPainPointsForm audienceId={a.id} />
          </section>
        );
      })}

      <section className="card space-y-3">
        <h2 className="font-semibold">{(audiences ?? []).length ? "Add another audience" : "Add your first audience"}</h2>
        <AddAudienceForm />
      </section>
    </div>
  );
}
