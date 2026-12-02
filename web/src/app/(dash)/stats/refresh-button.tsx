"use client";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, refreshStats } from "./actions";

export function RefreshStatsButton() {
  const [r, action] = useActionState<ActionResult, FormData>(refreshStats, {});
  return (
    <form action={action} className="text-right">
      <SubmitButton pendingText="Starting…">Refresh now</SubmitButton>
      {r.error && <p className="mt-1 text-xs text-red-600">{r.error}</p>}
    </form>
  );
}
