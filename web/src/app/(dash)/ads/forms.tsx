"use client";
import { AD_FORMATS, type IdentityKind, type LibraryAdRow } from "@ma/core";
import { useActionState } from "react";
import { keepValues } from "@/components/keep-values";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, addAd, addCompetitors, findCompetitors, refreshAds, saveAdDetails, saveIdentity } from "./actions";

function Result({ state }: { state: ActionResult }) {
  if (state.error) return <p className="text-sm text-red-600">{state.error}</p>;
  return state.ok ? <p className="text-sm text-emerald-700">{state.ok}</p> : null;
}

/** For forms that add something: keeps what was typed after an error, and starts empty after a success. */
function useAdd(send: (prev: ActionResult, form: FormData) => Promise<ActionResult>) {
  const [state, action] = useActionState<ActionResult & { added: number }, FormData>(
    async (prev, form) => {
      const result = await send({}, form);
      return { ...result, added: prev.added + (result.ok ? 1 : 0) };
    },
    { added: 0 },
  );
  return { state, action, key: state.added };
}

export function FindCompetitorsForm({ website, busy }: { website: string; busy: boolean }) {
  const [state, action] = useActionState<ActionResult, FormData>(findCompetitors, {});
  return (
    <form action={action} ref={keepValues} className="space-y-2">
      <label className="label" htmlFor="website">Your website</label>
      <div className="flex flex-wrap items-center gap-2">
        <input id="website" name="website" className="input max-w-xs" defaultValue={website} placeholder="flashblock.app" />
        <SubmitButton className="btn-primary" disabled={busy} pendingText="Starting…">{busy ? "Searching…" : "Suggest competitors"}</SubmitButton>
      </div>
      <p className="help">Claude reads the website and the product facts from your brand kit, then searches the web.</p>
      {state.error && <Result state={state} />}
    </form>
  );
}

export function AddCompetitorsForm() {
  const { state, action, key } = useAdd(addCompetitors);
  return (
    <form key={key} action={action} ref={keepValues} className="space-y-2">
      <label className="label" htmlFor="list">Add your own</label>
      <textarea id="list" name="list" rows={4} className="input" placeholder={"Opal\nquizlet.com\nhttps://www.facebook.com/ads/library/?view_all_page_id=…"} required />
      <p className="help">Names or links, one per line or separated by commas.</p>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Adding…">Add</SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

export function RefreshAdsButton({ id, busy }: { id: string; busy: boolean }) {
  const [state, action] = useActionState<ActionResult, FormData>(refreshAds, {});
  return (
    <form action={action} className="text-right">
      <input type="hidden" name="id" value={id} />
      <SubmitButton disabled={busy} pendingText="Starting…">{busy ? "Refreshing…" : "Refresh now"}</SubmitButton>
      {state.error && <p className="mt-1 text-xs text-red-600">{state.error}</p>}
    </form>
  );
}

const PLACEHOLDER: Record<IdentityKind, string> = { website: "example.com", facebook_page: "Page ID or Ad Library link", tiktok_advertiser: "Advertiser name" };

export function IdentityForm({ competitorId, kind }: { competitorId: string; kind: IdentityKind }) {
  const { state, action, key } = useAdd(saveIdentity);
  return (
    <form key={key} action={action} ref={keepValues} className="space-y-1">
      <input type="hidden" name="competitor_id" value={competitorId} />
      <input type="hidden" name="kind" value={kind} />
      <div className="flex gap-2">
        <input name="value" aria-label={PLACEHOLDER[kind]} className="input" placeholder={PLACEHOLDER[kind]} required />
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
      </div>
      {state.error && <Result state={state} />}
    </form>
  );
}

export function AddAdForm({ competitorId }: { competitorId: string }) {
  const { state, action, key } = useAdd(addAd);
  return (
    <form key={key} action={action} ref={keepValues} className="mt-3 space-y-3">
      <input type="hidden" name="competitor_id" value={competitorId} />
      <div className="grid gap-3 sm:grid-cols-4">
        <div>
          <label className="label" htmlFor="ad-platform">Platform</label>
          <select id="ad-platform" name="platform" className="input" defaultValue="tiktok">
            <option value="tiktok">TikTok</option>
            <option value="meta">Meta</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ad-format">Format</label>
          <select id="ad-format" name="format" className="input" defaultValue="video">
            {Object.entries(AD_FORMATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ad-start">First shown</label>
          <input id="ad-start" name="started_on" type="date" className="input" />
        </div>
        <div>
          <label className="label" htmlFor="ad-country">Country</label>
          <input id="ad-country" name="country" className="input" placeholder="DE" maxLength={2} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="ad-text">Text of the ad</label>
        <textarea id="ad-text" name="text" rows={3} className="input" />
      </div>
      <div>
        <label className="label" htmlFor="ad-hook">What happens in the first 3 seconds</label>
        <input id="ad-hook" name="hook" className="input" maxLength={300} placeholder="A phone lights up in a dark bedroom" />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="ad-link">Link to the ad</label>
          <input id="ad-link" name="link_url" className="input" placeholder="https://" />
        </div>
        <div>
          <label className="label" htmlFor="ad-cta">Button text</label>
          <input id="ad-cta" name="cta" className="input" placeholder="Download" />
        </div>
        <div>
          <label className="label" htmlFor="ad-landing">Landing page</label>
          <input id="ad-landing" name="landing_url" className="input" placeholder="https://" />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked /> Still running
      </label>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Adding…">Add ad</SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

export function AdDetailsForm({ ad }: { ad: Pick<LibraryAdRow, "id" | "cta" | "landing_url" | "hook"> }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveAdDetails, {});
  return (
    <form action={action} ref={keepValues} className="mt-2 space-y-2">
      <input type="hidden" name="id" value={ad.id} />
      <input name="hook" aria-label="What happens in the first 3 seconds" className="input" defaultValue={ad.hook} maxLength={300} placeholder="What happens in the first 3 seconds" />
      <input name="cta" aria-label="Button text" className="input" defaultValue={ad.cta} placeholder="Button text" />
      <input name="landing_url" aria-label="Landing page" className="input" defaultValue={ad.landing_url} placeholder="https:// landing page" />
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}
