"use client";
import type { Account } from "@ma/core";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { disconnectAccount, type FormState, saveAccount } from "./actions";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function AccountSettingsForm({ account }: { account: Account }) {
  const [state, action] = useActionState<FormState, FormData>(saveAccount, {});
  const times = account.slots.map((s) => s.time).join(", ");
  const days = new Set(account.slots[0]?.days ?? [0, 1, 2, 3, 4, 5, 6]);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={account.id} />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">Locale</label>
          <input className="input" name="locale" list="locales" defaultValue={account.locale} />
        </div>
        <div>
          <label className="label">Timezone</label>
          <input className="input" name="timezone" list="timezones" defaultValue={account.timezone} />
        </div>
      </div>
      <div>
        <label className="label">Posting times</label>
        <input className="input" name="times" defaultValue={times} placeholder="09:00, 18:00" />
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {DAYS.map((d, i) => (
          <label key={d} className="flex items-center gap-1">
            <input type="checkbox" name="days" value={i} defaultChecked={days.has(i)} /> {d}
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
        {state.ok && <span className="text-sm text-emerald-700">Saved.</span>}
        {state.error && <span className="text-sm text-red-600">{state.error}</span>}
      </div>
    </form>
  );
}

/** Asks first: the account stops posting, and its scheduled posts go back to review. */
export function DisconnectButton({ id, handle }: { id: string; handle: string }) {
  const [state, action] = useActionState<FormState, FormData>(disconnectAccount, {});
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton
        className="btn-danger"
        pendingText="Disconnecting…"
        onClick={(e) => {
          const ok = confirm(
            `Disconnect @${handle}?\n\nNothing will be posted to it until you reconnect. Its scheduled posts go back to the review queue. Its posts and settings are kept.`,
          );
          if (!ok) e.preventDefault();
        }}
      >
        Disconnect
      </SubmitButton>
      {state.error && <p className="mt-1 text-xs text-red-600">{state.error}</p>}
    </form>
  );
}
