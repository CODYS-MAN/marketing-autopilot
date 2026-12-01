import type { Playbook } from "@ma/core";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { scheduleLabel, TEMPLATE_LABEL } from "@/lib/playbooks";
import { createPlaybook } from "./actions";

export default async function PlaybooksPage() {
  const { supabase } = await requireBrand();
  const { data } = await supabase.from("playbooks").select("*").order("created_at").returns<Playbook[]>();
  const playbooks = data ?? [];
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Playbooks</h1>
        <p className="text-sm text-zinc-500">
          A playbook turns your brief and a reference carousel into new candidate carousels on a schedule. You pick one in the
          review queue; nothing posts without your approval.
        </p>
      </div>
      <div className="card divide-y divide-zinc-100 p-0">
        {playbooks.length === 0 && <p className="p-4 text-sm text-zinc-500">No playbooks yet.</p>}
        {playbooks.map((p) => (
          <Link key={p.id} href={`/playbooks/${p.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-zinc-50">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{p.name}</div>
              <div className="text-xs text-zinc-500">
                {p.candidates_per_run} candidate{p.candidates_per_run === 1 ? "" : "s"} · {scheduleLabel(p)} · {TEMPLATE_LABEL[p.template_status]}
              </div>
            </div>
            <span className={`rounded-full px-2 py-0.5 text-xs ${p.active ? "bg-emerald-100 text-emerald-800" : "bg-zinc-100 text-zinc-600"}`}>
              {p.active ? "running" : "paused"}
            </span>
          </Link>
        ))}
      </div>
      <form action={createPlaybook} className="card flex items-end gap-3">
        <div className="flex-1">
          <label className="label">New carousel playbook</label>
          <input className="input" name="name" placeholder="e.g. Exam tips carousel" required />
        </div>
        <SubmitButton className="btn-primary" pendingText="Creating…">
          Create
        </SubmitButton>
      </form>
    </div>
  );
}
