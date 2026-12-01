"use client";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, inviteMember, removeMember, revokeInvite } from "./actions";

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <span className="text-sm text-red-600">{r.error}</span>;
  if (r.ok) return <span className="text-sm text-emerald-700">{r.ok}</span>;
  return null;
}

export function InviteForm() {
  const [r, action] = useActionState<ActionResult, FormData>(inviteMember, {});
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="min-w-64 flex-1">
        <label className="label">Invite by email</label>
        <input className="input" type="email" name="email" placeholder="friend@example.com" required />
      </div>
      <SubmitButton className="btn-primary" pendingText="Inviting…">
        Invite
      </SubmitButton>
      <Msg r={r} />
    </form>
  );
}

export function RevokeInviteButton({ id }: { id: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(revokeInvite, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <SubmitButton>Revoke</SubmitButton>
      <Msg r={r} />
    </form>
  );
}

export function RemoveMemberButton({ userId }: { userId: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(removeMember, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="user_id" value={userId} />
      <SubmitButton className="btn-danger">Remove</SubmitButton>
      <Msg r={r} />
    </form>
  );
}
