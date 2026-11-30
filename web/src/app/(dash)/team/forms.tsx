"use client";
import { useActionState } from "react";
import { type ActionResult, inviteMember, removeMember, revokeInvite } from "./actions";

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <span className="text-sm text-red-600">{r.error}</span>;
  if (r.ok) return <span className="text-sm text-emerald-700">{r.ok}</span>;
  return null;
}

export function InviteForm() {
  const [r, action, pending] = useActionState<ActionResult, FormData>(inviteMember, {});
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="min-w-64 flex-1">
        <label className="label">Invite by email</label>
        <input className="input" type="email" name="email" placeholder="friend@example.com" required />
      </div>
      <button className="btn-primary" disabled={pending}>
        {pending ? "Inviting…" : "Invite"}
      </button>
      <Msg r={r} />
    </form>
  );
}

export function RevokeInviteButton({ id }: { id: string }) {
  const [r, action, pending] = useActionState<ActionResult, FormData>(revokeInvite, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <button className="btn" disabled={pending}>
        Revoke
      </button>
      <Msg r={r} />
    </form>
  );
}

export function RemoveMemberButton({ userId }: { userId: string }) {
  const [r, action, pending] = useActionState<ActionResult, FormData>(removeMember, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="user_id" value={userId} />
      <button className="btn-danger" disabled={pending}>
        Remove
      </button>
      <Msg r={r} />
    </form>
  );
}
