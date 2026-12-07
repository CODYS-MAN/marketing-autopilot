"use client";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, approveCreators, draftOffers, skipCreators } from "./actions";
import { Result } from "./ugc-forms";

/** The creators table inside one form, so the buttons act on the ticked rows. */
export function BulkForm({ children }: { children: React.ReactNode }) {
  const [draftState, draft] = useActionState<ActionResult, FormData>(draftOffers, {});
  const [approveState, approve] = useActionState<ActionResult, FormData>(approveCreators, {});
  const [skipState, skip] = useActionState<ActionResult, FormData>(skipCreators, {});
  return (
    <form action={draft} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton formAction={draft} pendingText="Starting…" title="Ticked creators, or every New creator with an email if none are ticked">
          Draft offers
        </SubmitButton>
        <SubmitButton formAction={approve} className="btn-primary" pendingText="Approving…" title="Ticked creators with a drafted offer">
          Approve ticked
        </SubmitButton>
        <SubmitButton formAction={skip} pendingText="Skipping…">
          Skip ticked
        </SubmitButton>
        <span className="text-xs text-zinc-500">With nothing ticked, &ldquo;Draft offers&rdquo; drafts every New creator.</span>
      </div>
      <Result state={draftState} />
      <Result state={approveState} />
      <Result state={skipState} />
      {children}
    </form>
  );
}

export function SelectAll() {
  return (
    <input
      type="checkbox"
      aria-label="Tick all"
      onChange={(e) => {
        const form = e.currentTarget.closest("form");
        form?.querySelectorAll<HTMLInputElement>('input[name="ids"]').forEach((i) => (i.checked = e.currentTarget.checked));
      }}
    />
  );
}
