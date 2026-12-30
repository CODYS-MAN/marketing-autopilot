"use client";
import { type AudienceIdea, audienceText } from "@ma/core";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { suggestAds } from "../plans/actions";
import { type ActionResult, addToAudiences, readAdsAgain, suggestAudiences } from "./actions";

const Failed = ({ r }: { r: ActionResult }) => (r.error ? <p className="text-sm text-red-600" role="alert">{r.error}</p> : null);

export function SuggestAudiencesForm({ again }: { again: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(suggestAudiences, {});
  return (
    <form action={action} className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className={again ? "btn" : "btn-primary"} pendingText="Starting…">{again ? "Suggest again" : "Suggest audiences"}</SubmitButton>
        <p className="text-xs text-zinc-500">Takes about two minutes. You can leave the page.{again && " A new list replaces this one."}</p>
      </div>
      <Failed r={r} />
    </form>
  );
}

export function ReadAgainForm() {
  const [r, action] = useActionState<ActionResult, FormData>(readAdsAgain, {});
  return (
    <form action={action} className="space-y-1">
      <SubmitButton pendingText="Starting…">Read their ads again</SubmitButton>
      <Failed r={r} />
    </form>
  );
}

/** Starts a list of ads for these people. The country comes from the last plan, or is asked for. */
export function AdsForAudienceForm({ a, market, countries }: { a: AudienceIdea; market: string | null; countries: { code: string; name: string }[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(suggestAds, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="audience" value={audienceText(a)} />
      <input type="hidden" name="age_min" value={a.age_min} />
      <input type="hidden" name="age_max" value={a.age_max} />
      <input type="hidden" name="interests" value={JSON.stringify(a.interests ?? [])} />
      <div className="flex flex-wrap items-center gap-2">
        {market ? <input type="hidden" name="market" value={market} /> : (
          <select name="market" className="input w-auto" defaultValue="" aria-label="Country" required>
            <option value="" disabled>Choose a country</option>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        )}
        <SubmitButton className="btn-primary" pendingText="Starting…">Suggest ads for them</SubmitButton>
      </div>
      <Failed r={r} />
    </form>
  );
}

export function AddAudienceForm({ a }: { a: AudienceIdea }) {
  const [r, action] = useActionState<ActionResult, FormData>(addToAudiences, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="n" value={a.n} />
      <input type="hidden" name="name" value={a.name} />
      <SubmitButton pendingText="Adding…">Add to your audiences</SubmitButton>
      <Failed r={r} />
    </form>
  );
}
