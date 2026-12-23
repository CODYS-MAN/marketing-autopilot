"use client";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, setPlaybookActive } from "./actions";

/** Pause / Resume: stops or restarts a playbook's scheduled runs without touching anything else. */
export function PlaybookSwitch({ id, active, started, what }: { id: string; active: boolean; started: boolean; what?: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(setPlaybookActive, {});
  const verb = active ? "Pause" : started ? "Resume" : "Start";
  return (
    <form action={action} className="text-right">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={String(!active)} />
      <SubmitButton className={active || !what ? "btn" : "btn-primary"} pendingText={active ? "Pausing…" : "Starting…"}>
        {what ? `${verb} ${what}` : verb}
      </SubmitButton>
      {r.error && <p className="mt-1 text-sm text-red-600">{r.error}</p>}
      {r.ok && <p className="mt-1 text-sm text-emerald-700">{r.ok}</p>}
    </form>
  );
}
