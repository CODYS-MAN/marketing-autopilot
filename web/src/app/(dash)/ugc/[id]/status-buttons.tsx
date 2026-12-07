"use client";
import type { UgcStatus } from "@ma/core";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, setCreatorStatus } from "../actions";
import { Result } from "../ugc-forms";

export function StatusButtons({ id, moves }: { id: string; moves: { status: UgcStatus; label: string }[] }) {
  const [state, action] = useActionState<ActionResult, FormData>(setCreatorStatus, {});
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {moves.map((m) => (
          <form key={m.status} action={action}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="status" value={m.status} />
            <SubmitButton className={m.status === "approved" ? "btn-primary" : "btn"}>{m.label}</SubmitButton>
          </form>
        ))}
      </div>
      <Result state={state} />
    </div>
  );
}
