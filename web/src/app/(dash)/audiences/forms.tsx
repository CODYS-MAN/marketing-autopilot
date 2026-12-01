"use client";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, addAudience, addPainPoints, saveAudience, savePainPoint } from "./actions";

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <span className="text-sm text-red-600">{r.error}</span>;
  if (r.ok) return <span className="text-sm text-emerald-700">{r.ok}</span>;
  return null;
}

export function AddAudienceForm() {
  const [r, action] = useActionState<ActionResult, FormData>(addAudience, {});
  return (
    <form action={action} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label">Audience</label>
          <input className="input" name="name" placeholder="University students" required />
        </div>
        <div className="sm:col-span-2">
          <label className="label">Who they are</label>
          <input className="input" name="description" placeholder="18–24, studying for exams, phone always within reach" />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Adding…">
          Add audience
        </SubmitButton>
        <Msg r={r} />
      </div>
    </form>
  );
}

export function AudienceEditForm({ id, name, description }: { id: string; name: string; description: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(saveAudience, {});
  return (
    <form action={action} className="grid flex-1 gap-2 sm:grid-cols-3">
      <input type="hidden" name="id" value={id} />
      <input className="input font-medium" name="name" defaultValue={name} aria-label="Audience name" required />
      <input className="input sm:col-span-2" name="description" defaultValue={description} placeholder="Who they are" aria-label="Who they are" />
      <div className="flex items-center gap-3 sm:col-span-3">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
        <Msg r={r} />
      </div>
    </form>
  );
}

export function AddPainPointsForm({ audienceId }: { audienceId: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(addPainPoints, {});
  return (
    <form action={action} className="space-y-2" key={r.ok ?? "form"}>
      <input type="hidden" name="audience_id" value={audienceId} />
      <textarea
        className="input min-h-20 text-sm"
        name="pain_points"
        placeholder={"One pain point per line, in their words, e.g.\nI open TikTok to check one thing and lose an hour\nI reread my notes but forget everything by the exam"}
      />
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Adding…">Add pain points</SubmitButton>
        <Msg r={r} />
      </div>
    </form>
  );
}

export function PainPointEditForm({ id, description }: { id: string; description: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(savePainPoint, {});
  return (
    <form action={action} className="flex min-w-0 flex-1 items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <input className="input text-sm" name="description" defaultValue={description} aria-label="Pain point" required />
      <SubmitButton className="btn text-sm">Save</SubmitButton>
      {r.error && <Msg r={r} />}
    </form>
  );
}
