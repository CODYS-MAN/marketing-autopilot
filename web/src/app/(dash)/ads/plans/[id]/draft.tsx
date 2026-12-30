import { type AdDraft, type AdDraftObject, type AdPlan, type AdsConnection, adsManagerUrl, type CheckState, type DraftCheck, draftLocked, READINESS, setupFromPlan, setupRows } from "@ma/core";
import { CopyButton } from "@/components/copy-button";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { serverEnv } from "@/lib/env";
import { disconnectMeta } from "../../actions";
import { day } from "../../format";
import { ApproveForm, CheckForm } from "../forms";
import { Out } from "./analysis";

const STATE: Record<CheckState, { mark: string; word: string; color: string }> = {
  ok: { mark: "✓", word: "In place", color: "text-emerald-700" },
  missing: { mark: "✕", word: "Missing", color: "text-red-700" },
  unknown: { mark: "?", word: "Check yourself", color: "text-amber-700" },
};

function Checks({ checks }: { checks: DraftCheck[] }) {
  return (
    <ul className="space-y-2">
      {checks.map((c) => (
        <li key={c.key} className="flex gap-2">
          <span className={`w-4 shrink-0 text-center font-semibold ${STATE[c.state].color}`} title={STATE[c.state].word} aria-label={STATE[c.state].word} role="img">{STATE[c.state].mark}</span>
          <div className="min-w-0">
            <p><span className="font-medium">{c.title}</span>{c.detail && <span className="text-zinc-600">. {c.detail}</span>}</p>
            {c.fix && <p className="text-zinc-600">{c.fix}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Copy one by one into Ads Manager, or read before approving. */
function Setup({ rows }: { rows: { label: string; value: string }[] }) {
  const copyable = ["Campaign name", "Primary text", "Headline", "Description", "Link"];
  return (
    <dl className="divide-y divide-zinc-100">
      {rows.map((r, i) => (
        <div key={i} className="gap-3 py-2 sm:grid sm:grid-cols-[11rem_1fr_auto]">
          <dt className="text-zinc-500">{r.label}</dt>
          <dd className="min-w-0 whitespace-pre-line break-words">{r.value}</dd>
          {copyable.includes(r.label) && r.value ? <CopyButton text={r.value} className="text-xs underline" /> : <span />}
        </div>
      ))}
    </dl>
  );
}

const addDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export function DraftSection(o: { plan: AdPlan; number: number; brand: string; draft: AdDraft | null; objects: AdDraftObject[]; connection: AdsConnection | null; owner: boolean }) {
  const { plan, draft, connection: c } = o;
  const hand = setupFromPlan({ brand: o.brand, plan });
  if (!hand) return null;
  const setup = draft?.setup ?? null;
  const rows = setupRows(setup ? { ...setup, days: hand.days } : hand);
  const locked = draftLocked(draft, o.objects);
  const made = o.objects.find((x) => x.kind === "campaign" && x.external_id);
  // eslint-disable-next-line react-hooks/purity -- a server component: rendered once per request
  const connected = c?.status === "connected" && (!c.expires_at || new Date(c.expires_at).getTime() > Date.now());
  const configured = !!serverEnv.metaAdsConfigId();
  const missing = draft?.checks.some((x) => x.state === "missing") ?? false;

  return (
    <section className="card space-y-5 text-sm">
      <div>
        <h3 className="text-base font-semibold">{o.number}. Setup in Meta Ads</h3>
        <p className="max-w-3xl text-zinc-600">One new campaign for installs of your iPhone app, paused. Nothing here can switch it on, and no other campaign is touched.</p>
      </div>

      {draft?.status === "created" && setup && made && (
        <div className="space-y-2 rounded-md bg-emerald-50 p-3 text-emerald-900">
          <p className="font-medium">The draft is in Meta Ads, paused. <Out href={adsManagerUrl(setup.account.id, made.external_id!)}>Open it in Ads Manager ↗</Out></p>
          <p>It has no ads yet. When your videos are ready, add them to {hand.ad_sets.length > 1 ? "each ad set" : "the ad set"} there, with the text, headline and link below. Then switch the campaign on yourself.</p>
        </div>
      )}
      {draft?.status === "approved" && <p className="text-zinc-600"><Working>Creating the campaign in Meta Ads, paused</Working></p>}
      {draft?.last_error && (draft.status === "failed" || draft.status === "blocked") && (
        <div className="space-y-1 rounded-md bg-red-50 p-3 text-red-800">
          <p>{draft.last_error}</p>
          {made && setup && <p>Part of it is already there, paused. <Out href={adsManagerUrl(setup.account.id, made.external_id!)}>Open it in Ads Manager ↗</Out></p>}
        </div>
      )}

      {!locked && (
        <div className="space-y-3">
          <h4 className="font-medium">{draft?.checks.length ? "Is everything ready for install ads?" : "What install ads need first"}</h4>
          {draft?.status === "checking" ? <p className="text-zinc-600"><Working>Checking your ad account</Working></p> : <Checks checks={draft?.checks.length ? draft.checks : READINESS} />}
          {missing && draft?.status === "blocked" && <p className="rounded-md bg-amber-50 p-3 text-amber-900">Fix what is missing first. We don&rsquo;t switch to a traffic campaign instead: it brings clicks, not installs.</p>}
          {!configured ? (
            <p className="text-zinc-600">Drafts can&rsquo;t be created from here yet, so enter the setup below by hand in <Out href="https://adsmanager.facebook.com/">Ads Manager</Out>.</p>
          ) : connected ? (
            <>
              {draft?.status !== "checking" && <CheckForm id={plan.id} startOn={draft && draft.start_on > addDays(0) ? draft.start_on : addDays(3)} min={addDays(1)} again={!!draft} />}
              <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                <span>Meta Ads is connected{c.expires_at ? ` until ${day(c.expires_at)}` : ""}.</span>
                {o.owner && <form action={disconnectMeta}><input type="hidden" name="kind" value="meta_ads" /><SubmitButton className="underline">Disconnect</SubmitButton></form>}
              </div>
            </>
          ) : o.owner ? (
            <div className="space-y-1">
              {c && <p className="text-red-700">The Meta login ended.{c.last_error && <> Meta said: &ldquo;{c.last_error}&rdquo;</>}</p>}
              <a href={`/api/ads/meta/connect?for=drafts&plan=${plan.id}`} className="btn">{c ? "Connect Meta Ads again" : "Connect Meta Ads"}</a>
              <p className="help">So we can check your ad account and create the paused draft for you. Or enter the setup below by hand.</p>
            </div>
          ) : (
            <p className="text-zinc-600">Ask an owner of the workspace to connect Meta Ads, or enter the setup below by hand.</p>
          )}
        </div>
      )}

      <div>
        <h4 className="font-medium">{setup ? "The full setup" : "The setup to enter by hand"}</h4>
        <Setup rows={rows} />
      </div>

      {setup && draft?.setup_hash && (draft.status === "ready" || (draft.status === "failed" && draft.approved_hash === draft.setup_hash)) && (
        <div className="rounded-md border border-zinc-200 p-3">
          {o.owner ? (
            <ApproveForm id={plan.id} hash={draft.setup_hash} label={draft.status === "failed" ? "Try again" : "Approve and create the paused draft"} />
          ) : (
            <p className="text-zinc-600">An owner of the workspace has to approve this setup before it goes to Meta.</p>
          )}
        </div>
      )}
    </section>
  );
}
