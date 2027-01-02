"use client";
import { type AudienceIdea, audienceText, type TopAd, type TopKind } from "@ma/core";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { makeVersions, suggestAds } from "../plans/actions";
import { type ActionResult, addToAudiences, findTopAds, readAdsAgain, suggestAudiences } from "./actions";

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

type Country = { code: string; name: string };
/** The country comes from the last plan, or is asked for. */
const Market = ({ market, countries }: { market: string | null; countries: Country[] }) =>
  market ? <input type="hidden" name="market" value={market} /> : (
    <select name="market" className="input w-auto" defaultValue="" aria-label="Country" required>
      <option value="" disabled>Choose a country</option>
      {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
    </select>
  );

export function TopAdsForm({ a, kind, label }: { a: AudienceIdea; kind: TopKind; label: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(findTopAds, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="n" value={a.n} />
      <input type="hidden" name="name" value={a.name} />
      <input type="hidden" name="kind" value={kind} />
      <SubmitButton pendingText="Starting…">{label}</SubmitButton>
      <Failed r={r} />
    </form>
  );
}

export function VersionsForm({ audience, kind, ad, market, countries }: { audience: number; kind: TopKind; ad: TopAd; market: string | null; countries: Country[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(makeVersions, {});
  const id = `seen-${audience}-${kind}-${ad.n}`;
  return (
    <form action={action} className="mt-2 max-w-2xl space-y-2">
      <input type="hidden" name="audience" value={audience} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="watch" value={ad.watch} />
      <div>
        <label className="label" htmlFor={id}>What happens in the video? <span className="font-normal text-zinc-500">(optional)</span></label>
        <textarea id={id} name="seen" rows={3} maxLength={1000} className="input" defaultValue={ad.look?.video} placeholder="A girl in bed opens Instagram, but a quiz covers the screen. She sighs, answers three questions, and scrolls." />
        <p className="help">{ad.look ? <>The app wrote this from six pictures, without the sound. Watch the ad and correct it: the scripts follow it closely.</> : <>The app hasn&rsquo;t seen this video. Watch it, then write one or two sentences: the scripts will follow it much more closely.</>}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Market market={market} countries={countries} />
        <SubmitButton className="btn-primary" pendingText="Starting…">Write 3 scripts</SubmitButton>
      </div>
      <Failed r={r} />
    </form>
  );
}

/** Starts a list of ads for these people. */
export function AdsForAudienceForm({ a, market, countries }: { a: AudienceIdea; market: string | null; countries: Country[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(suggestAds, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="audience" value={audienceText(a)} />
      <input type="hidden" name="age_min" value={a.age_min} />
      <input type="hidden" name="age_max" value={a.age_max} />
      <input type="hidden" name="interests" value={JSON.stringify(a.interests ?? [])} />
      <div className="flex flex-wrap items-center gap-2">
        <Market market={market} countries={countries} />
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
