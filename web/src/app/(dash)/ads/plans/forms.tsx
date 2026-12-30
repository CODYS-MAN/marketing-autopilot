"use client";
import { type AdPlan, IDEAS_PER_RUN, MAX_PICKED, PLAN_CURRENCIES, sizeWords, VARIATIONS } from "@ma/core";
import { useActionState } from "react";
import { keepValues } from "@/components/keep-values";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, analyseAgain, approveDraft, checkDraft, chooseCampaign, createPlan, deletePlan, pickAds, saveHook, savePlan, suggestAds, writeIdeas } from "./actions";

function Result({ r }: { r: ActionResult }) {
  if (r.error) return <p className="text-sm text-red-600" role="alert">{r.error}</p>;
  return r.ok ? <p className="text-sm text-emerald-700" role="status">{r.ok}</p> : null;
}

type Country = { code: string; name: string };

function WhoFields({ plan, countries }: { plan: Partial<Pick<AdPlan, "market" | "audience">>; countries: Country[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div>
        <label className="label" htmlFor="plan-market">Country</label>
        <select id="plan-market" name="market" className="input" defaultValue={plan.market ?? ""} required>
          <option value="" disabled>Choose a country</option>
          {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="plan-audience">Who the ads are for</label>
        <input id="plan-audience" name="audience" className="input" defaultValue={plan.audience} maxLength={500} placeholder="University students who study on their phone" required />
      </div>
    </div>
  );
}

/** Ages, budget, and what a draft in Meta Ads needs to know. */
function CampaignFields({ plan }: { plan: Partial<AdPlan> }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <div>
          <label className="label" htmlFor="plan-min">Youngest age</label>
          <input id="plan-min" name="age_min" type="number" min={18} max={65} className="input" defaultValue={plan.age_min ?? 18} required />
        </div>
        <div>
          <label className="label" htmlFor="plan-max">Oldest age</label>
          <input id="plan-max" name="age_max" type="number" min={18} max={65} className="input" defaultValue={plan.age_max ?? 65} required />
        </div>
        <div>
          <label className="label" htmlFor="plan-budget">Budget a day</label>
          <input id="plan-budget" name="daily_budget" type="number" min={0.01} step={0.01} className="input" defaultValue={plan.daily_budget ?? undefined} placeholder="20" required />
        </div>
        <div>
          <label className="label" htmlFor="plan-currency">Currency</label>
          <select id="plan-currency" name="currency" className="input" defaultValue={plan.currency ?? "USD"} required>
            {PLAN_CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="plan-days">Days</label>
          <input id="plan-days" name="days" type="number" min={2} max={90} className="input" defaultValue={plan.days ?? undefined} placeholder="7" required />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="plan-app">App Store link <span className="font-normal text-zinc-400">(optional)</span></label>
          <input id="plan-app" name="app_store_url" type="url" className="input" defaultValue={plan.app_store_url ?? ""} placeholder="https://apps.apple.com/us/app/…" />
          <p className="help">Needed for a draft in Meta Ads.</p>
        </div>
        <div>
          <label className="label" htmlFor="plan-account">Meta ad account ID <span className="font-normal text-zinc-400">(optional)</span></label>
          <input id="plan-account" name="ad_account_id" className="input" defaultValue={plan.ad_account_id ?? ""} placeholder="123456789" />
          <p className="help">The number after act= in the address of Ads Manager. You can add it later.</p>
        </div>
      </div>
    </>
  );
}

/**
 * A new plan, or with `id` the details of an existing one. The names of the countries come from the server:
 * browsers name some of them differently, which React takes for an error.
 */
export function PlanForm({ plan, id, countries }: { plan: Partial<AdPlan>; id?: string; countries: Country[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(id ? savePlan : createPlan, {});
  return (
    <form action={action} ref={keepValues} className="space-y-4">
      {id && <input type="hidden" name="id" value={id} />}
      <WhoFields plan={plan} countries={countries} />
      <CampaignFields plan={plan} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="plan-results">Results so far <span className="font-normal text-zinc-400">(optional)</span></label>
          <textarea id="plan-results" name="earlier_results" rows={3} maxLength={2000} className="input" defaultValue={plan.earlier_results} placeholder="What earlier ads or promoted posts cost and brought" />
        </div>
        <div>
          <label className="label" htmlFor="plan-notes">Anything else <span className="font-normal text-zinc-400">(optional)</span></label>
          <textarea id="plan-notes" name="notes" rows={3} maxLength={2000} className="input" defaultValue={plan.notes} placeholder="Ideas to include or avoid" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className={id ? "btn" : "btn-primary"} pendingText={id ? "Saving…" : "Starting…"}>{id ? "Save" : "Analyse competitors"}</SubmitButton>
        <Result r={r} />
      </div>
    </form>
  );
}

/**
 * One click once a country and an audience are known; before that it asks for them.
 * `read` is the day the competitors' ads were last read, if they'd be used again.
 */
export function SuggestForm({ countries, known, audience, read }: { countries: Country[]; known: Pick<AdPlan, "market" | "audience"> | null; audience?: string; read: string | null }) {
  const [r, action] = useActionState<ActionResult, FormData>(suggestAds, {});
  return (
    <form action={action} ref={keepValues} className="space-y-3">
      {!known && <WhoFields plan={{ audience }} countries={countries} />}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Starting…">Suggest ads</SubmitButton>
        <p className="text-xs text-zinc-500">{read ? "Takes a minute or two." : "Takes a few minutes, because the ads are read first."} You can leave the page.</p>
      </div>
      <Result r={r} />
      {known && (
        <details className="text-sm">
          <summary className="cursor-pointer text-zinc-600">Change the country or audience</summary>
          <div className="mt-3 space-y-3">
            <WhoFields plan={known} countries={countries} />
            {read && (
              <label className="flex items-start gap-2">
                <input type="checkbox" name="fresh" className="mt-0.5" />
                <span>Read their ads again first. That was last done on {read} and takes a few minutes longer.</span>
              </label>
            )}
          </div>
        </details>
      )}
    </form>
  );
}

/** Variations of one ad, or with no `like` the whole list again after a failure. */
export function WriteIdeasForm({ id, like, label, busy = false }: { id: string; like?: number; label: string; busy?: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(writeIdeas, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="id" value={id} />
      {like !== undefined && <input type="hidden" name="like" value={like} />}
      <SubmitButton disabled={busy} pendingText="Starting…" title={like !== undefined ? `Writes ${VARIATIONS} variations of this ad` : `Writes ${IDEAS_PER_RUN} ads`}>{label}</SubmitButton>
      {r.error && <Result r={r} />}
    </form>
  );
}

/** The tick boxes stand in the cards of the ads and belong to this form by its id. */
export const PICK_FORM = "pick-ads";

export function PickForm({ plan }: { plan: AdPlan }) {
  const [r, action] = useActionState<ActionResult, FormData>(pickAds, {});
  return (
    <form id={PICK_FORM} action={action} ref={keepValues} className="space-y-4">
      <input type="hidden" name="id" value={plan.id} />
      <CampaignFields plan={plan} />
      {plan.interests.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="label">Only people interested in at least one of these</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {plan.interests.map((i) => (
              <label key={i.id} className="flex items-center gap-2"><input type="checkbox" name="interest" value={i.id} defaultChecked={!i.off} /> {i.name} <span className="text-xs text-zinc-500">{sizeWords(i)}</span></label>
            ))}
          </div>
          <p className="help">Untick them all to let Meta show the ads to everybody of these ages.</p>
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className={plan.picked ? "btn" : "btn-primary"} pendingText="Saving…">{plan.picked ? "Save changes" : "Show the setup"}</SubmitButton>
        {r.error || r.ok ? <Result r={r} /> : <p className="text-xs text-zinc-500">Nothing goes to Meta yet. Up to {MAX_PICKED} ads.</p>}
      </div>
    </form>
  );
}

export function AnalyseAgainForm({ id, label = "Analyse again", busy = false }: { id: string; label?: string; busy?: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(analyseAgain, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="id" value={id} />
      <SubmitButton disabled={busy} pendingText="Starting…">{label}</SubmitButton>
      {r.error && <Result r={r} />}
    </form>
  );
}

export function DeletePlanForm({ id, list = false }: { id: string; list?: boolean }) {
  return (
    <form action={deletePlan} className={list ? "" : "border-t border-zinc-100 pt-4"} onSubmit={(e) => { if (!confirm(list ? "Delete this list for good? Its scripts go with it." : "Delete this plan for good? Its analysis and scripts go with it.")) e.preventDefault(); }}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton className="btn-danger" pendingText="Deleting…">{list ? "Delete this list" : "Delete this plan"}</SubmitButton>
      <p className="help">Deletes {list ? "the ads and their scripts" : "the analysis and the scripts"}. The competitors and their ads stay.</p>
    </form>
  );
}

export function ChooseForm({ id, campaign, label, primary, busy }: { id: string; campaign: number; label: string; primary: boolean; busy: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(chooseCampaign, {});
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="campaign" value={campaign} />
      <SubmitButton className={primary ? "btn-primary" : "btn"} disabled={busy} pendingText="Starting…">{label}</SubmitButton>
      {r.error && <Result r={r} />}
    </form>
  );
}

export function HookForm({ ad, hook }: { ad: string; hook: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(saveHook, {});
  return (
    <form action={action} ref={keepValues} className="space-y-1">
      <input type="hidden" name="ad" value={ad} />
      <div className="flex gap-2">
        <input name="hook" className="input" aria-label="What happens in the first 3 seconds" defaultValue={hook} maxLength={300} placeholder="What happens in the first 3 seconds?" />
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
      <Result r={r} />
    </form>
  );
}

export function CheckForm({ id, startOn, min, again }: { id: string; startOn: string; min: string; again: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(checkDraft, {});
  return (
    <form action={action} ref={keepValues} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="start-on">Start date</label>
          <input id="start-on" name="start_on" type="date" className="input" defaultValue={startOn} min={min} required />
        </div>
        <SubmitButton pendingText="Starting…">{again ? "Check again" : "Check my ad account"}</SubmitButton>
      </div>
      {r.error && <Result r={r} />}
    </form>
  );
}

export function ApproveForm({ id, hash, label }: { id: string; hash: string; label: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(approveDraft, {});
  return (
    // A new hash is a new setup, which needs a new tick.
    <form key={hash} action={action} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="hash" value={hash} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="not_special" className="mt-0.5" required />
        <span>These ads aren&rsquo;t about credit, jobs, housing, politics or social issues. Meta has special rules for those.</span>
      </label>
      <SubmitButton className="btn-primary" pendingText="Approving…">{label}</SubmitButton>
      {r.error && <Result r={r} />}
    </form>
  );
}
