"use client";
import type { ResearchSuggestion } from "@ma/core";
import { useActionState } from "react";
import { keepValues } from "@/components/keep-values";
import { SubmitButton } from "@/components/submit-button";
import { acceptSuggestion, type ActionResult, addApp, setSuggestionStatus, startResearch } from "./actions";

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <p className="text-sm text-red-600">{r.error}</p>;
  return r.ok ? <p className="text-sm text-emerald-700">{r.ok}</p> : null;
}

export function StartButton({ busy, again }: { busy: boolean; again: boolean }) {
  const [r, action] = useActionState<ActionResult>(startResearch, {});
  return (
    <form action={action} className="space-y-1">
      <SubmitButton className="btn-primary" disabled={busy} pendingText="Starting…">{busy ? "Reading reviews…" : again ? "Read reviews again" : "Read reviews"}</SubmitButton>
      {r.error && <Msg r={r} />}
    </form>
  );
}

export function SuggestionForm({ s, audiences }: { s: Pick<ResearchSuggestion, "id" | "pain" | "audience_id">; audiences: { id: string; name: string }[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(acceptSuggestion, {});
  return (
    <form action={action} ref={keepValues} className="space-y-2">
      <input type="hidden" name="id" value={s.id} />
      <input type="hidden" name="status" value="rejected" />
      <textarea className="input block resize-none font-medium [field-sizing:content]" name="pain" defaultValue={s.pain} aria-label="Pain point" maxLength={500} rows={1} required />
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto max-w-full" name="audience_id" defaultValue={s.audience_id ?? (audiences.length === 1 ? audiences[0]!.id : "")} aria-label="Audience" required>
          <option value="" disabled>Choose an audience</option>
          {audiences.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <SubmitButton className="btn-primary" formAction={action} pendingText="Adding…">Add to this audience</SubmitButton>
        <SubmitButton formAction={setSuggestionStatus} formNoValidate>Not this one</SubmitButton>
      </div>
      {r.error && <Msg r={r} />}
    </form>
  );
}

export function AddAppForm() {
  const [r, action] = useActionState<ActionResult & { added: number }, FormData>(
    async (prev, form) => {
      const result = await addApp({}, form);
      return { ...result, added: prev.added + (result.ok ? 1 : 0) };
    },
    { added: 0 },
  );
  return (
    <form key={r.added} action={action} ref={keepValues} className="space-y-2">
      <label className="label" htmlFor="link">Add an app</label>
      <div className="flex flex-wrap items-center gap-2">
        <input id="link" name="link" className="input max-w-md" placeholder="https://apps.apple.com/us/app/…/id546473125" required />
        <SubmitButton pendingText="Adding…">Add</SubmitButton>
      </div>
      <p className="help">Paste its App Store link. Bigger apps teach more: they have more reviews. It doesn&rsquo;t have to be a competitor, only an app your customers use.</p>
      <Msg r={r} />
    </form>
  );
}
