import { type AdPlan, type AdsCompetitor, type AdsCounts, type AdsIdentity, type AdsSettings, type AdsSync, daysRunning, IDEAS_PER_RUN, openChoices, REUSE_DAYS } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { confirmCompetitor, removeCompetitor } from "./actions";
import { AddCompetitorsForm, FindCompetitorsForm } from "./forms";
import { ago, country, day, num, planCountries } from "./format";
import { ConnectionNotice, loadConnection } from "./notices";
import { SuggestForm } from "./plans/forms";

type Row = AdsCompetitor & { ads_competitor_identities: Pick<AdsIdentity, "kind" | "external_id" | "status">[] };

type Plan = Pick<AdPlan, "id" | "kind" | "market" | "audience" | "running" | "analysed_at" | "created_at"> & { first_ad: string | null };

const hasPage = (c: Row) => c.ads_competitor_identities.some((i) => i.kind === "facebook_page" && i.status === "confirmed");

function IdButton({ id, action, children, className }: { id: string; action: (f: FormData) => Promise<void>; children: string; className?: string }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton className={className}>{children}</SubmitButton>
    </form>
  );
}

/** The short way from competitors to scripts. The result is a plan of its own, on the Plans tab. */
function SuggestAds({ brand, competitors, plans, audience }: { brand: { name: string; product_facts: string }; competitors: number; plans: Plan[]; audience?: string }) {
  const last = plans[0] ?? null;
  const lists = plans.filter((p) => p.kind === "ads");
  const writing = lists.find((p) => p.running === "ideas" && !p.first_ad);
  const written = lists.find((p) => p.first_ad);
  // eslint-disable-next-line react-hooks/purity -- a server component: rendered once per request
  const since = new Date(Date.now() - REUSE_DAYS * 86_400_000).toISOString();
  const read = last && plans.find((p) => p.market === last.market && p.audience === last.audience && p.analysed_at && p.analysed_at > since)?.analysed_at;
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Suggest ads</h2>
        <p className="max-w-3xl text-sm text-zinc-500">
          Claude finds the ideas in your competitors&rsquo; ads that fit {brand.name} best, and writes {IDEAS_PER_RUN} short video scripts of your own: some to make with AI, some for a creator to film.
        </p>
        {last && <p className="mt-1 text-sm">{country(last.market)}: {last.audience}</p>}
      </div>
      {!brand.product_facts.trim() ? (
        <p className="text-sm">First describe your product in the <Link href="/brand" className="underline">brand kit</Link>.</p>
      ) : competitors === 0 ? (
        <p className="text-sm">First add competitors below.</p>
      ) : writing ? (
        <p className="flex flex-wrap items-center gap-3 text-sm text-zinc-600"><Working>Writing ads</Working><Link href={`/ads/plans/${writing.id}`} className="underline">Open the list</Link></p>
      ) : (
        <SuggestForm countries={planCountries()} known={last && { market: last.market, audience: last.audience }} audience={audience} read={read ? day(read) : null} />
      )}
      {!writing && written && <p className="text-sm"><Link href={`/ads/plans/${written.id}`} className="underline">Open your last list</Link> <span className="text-zinc-500">from {day(written.created_at)}</span></p>}
    </section>
  );
}

export default async function AdsPage({ searchParams }: PageProps<"/ads">) {
  const sp = await searchParams;
  const ctx = await requireBrand();
  const { supabase, brand } = ctx;
  const [settings, competitors, counts, syncs, blog, connection, plans, audience] = await Promise.all([
    supabase.from("ads_settings").select("*").eq("brand_id", brand.id).maybeSingle<AdsSettings>(),
    supabase.from("ads_competitors").select("*, ads_competitor_identities(kind, external_id, status)").eq("brand_id", brand.id).order("created_at").limit(500).returns<Row[]>(),
    supabase.from("ads_competitor_counts").select("*").returns<AdsCounts[]>(),
    supabase.from("ads_library_sync_latest").select("*").eq("brand_id", brand.id).returns<AdsSync[]>(),
    supabase.from("blog_settings").select("site_host").eq("brand_id", brand.id).maybeSingle<{ site_host: string }>(),
    loadConnection(ctx),
    supabase.from("ad_plans").select("id, kind, market, audience, running, analysed_at, created_at, first_ad:ideas->0->>n").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(20).returns<Plan[]>(),
    supabase.from("audiences").select("name").eq("brand_id", brand.id).eq("active", true).order("created_at").limit(1).returns<{ name: string }[]>(),
  ]);
  const error = settings.error ?? competitors.error ?? counts.error ?? syncs.error ?? plans.error ?? audience.error;
  // Shown by the error screen: an empty list would look as if everything was gone.
  if (error) throw new Error(error.message);
  const rows = competitors.data ?? [];
  const suggested = rows.filter((r) => r.status === "suggested");
  const confirmed = rows.filter((r) => r.status === "confirmed");
  const removed = rows.filter((r) => r.status === "removed");
  const countsOf = new Map((counts.data ?? []).map((c) => [c.competitor_id, c]));
  const syncOf = new Map((syncs.data ?? []).map((s) => [s.competitor_id, s]));
  const finding = settings.data?.finding_competitors ?? false;
  const website = settings.data?.website ?? blog.data?.site_host ?? "";

  return (
    <div className="space-y-6">
      {(finding || confirmed.some((c) => c.lookup === "running")) && <AutoRefresh ms={5000} />}
      {sp.connected === "1" && connection?.status === "connected" && <p className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">Meta is connected. Ads appear within a few minutes.</p>}
      {typeof sp.error === "string" && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{sp.error}</p>}
      <ConnectionNotice ctx={ctx} connection={connection} manage />
      <SuggestAds brand={brand} competitors={confirmed.length} plans={plans.data ?? []} audience={audience.data?.[0]?.name} />

      <section className="card space-y-3">
        <h2 className="font-semibold">Competitors <span className="font-normal text-zinc-400">{confirmed.length}</span></h2>
        {confirmed.length === 0 ? (
          <p className="text-sm text-zinc-500">None yet. Let Claude suggest some, or add your own below.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-2 pr-4 font-medium">Name</th>
                  <th className="py-2 pr-4 text-right font-medium">Running ads</th>
                  <th className="py-2 pr-4 text-right font-medium">All ads</th>
                  <th className="py-2 pr-4 text-right font-medium">Longest running</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {confirmed.map((c) => {
                  const n = countsOf.get(c.id);
                  const sync = syncOf.get(c.id);
                  // Without a Page nobody has looked, which is not the same as no ads.
                  const known = !!n || (!!sync?.last_ok_at && hasPage(c));
                  const longest = n?.oldest_running_start ? daysRunning({ started_on: n.oldest_running_start, stops_on: null, active: true, last_seen_at: sync?.last_ok_at ?? new Date().toISOString() }) : null;
                  return (
                    <tr key={c.id}>
                      <td className="py-2 pr-4">
                        <Link href={`/ads/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                        {n?.has_sample && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">Sample</span>}
                        <div className="text-xs text-zinc-500">{c.ads_competitor_identities.find((i) => i.kind === "website" && i.status === "confirmed")?.external_id}</div>
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{known ? num(n?.running ?? 0) : "—"}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{known ? num(n?.ads ?? 0) : "—"}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{longest ? `${num(longest)} days` : "—"}</td>
                      <td className="py-2 text-zinc-600"><Status c={c} sync={sync} connected={connection?.status === "connected"} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {suggested.length > 0 && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Suggestions <span className="font-normal text-zinc-400">{suggested.length}</span></h2>
          <ul className="divide-y divide-zinc-100">
            {suggested.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="max-w-3xl">
                  <span className="font-medium">{c.name}</span>
                  {c.input && <a href={`https://${c.input}`} target="_blank" rel="noreferrer" className="ml-2 text-sm text-zinc-500 underline">{c.input}</a>}
                  <p className="text-sm text-zinc-500">{c.reason}</p>
                </div>
                <div className="flex gap-2">
                  <IdButton id={c.id} action={confirmCompetitor} className="btn-primary">Confirm</IdButton>
                  <IdButton id={c.id} action={removeCompetitor}>Remove</IdButton>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card grid gap-6 md:grid-cols-2">
        <div className="space-y-3">
          <FindCompetitorsForm website={website} busy={finding} />
          {finding && <Working className="text-sm text-zinc-600">Searching the web. This takes a few minutes.</Working>}
          {!finding && settings.data?.last_error && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{settings.data.last_error}</p>}
        </div>
        <AddCompetitorsForm />
      </section>

      {removed.length > 0 && (
        <details className="text-sm text-zinc-500">
          <summary className="cursor-pointer">Removed ({removed.length})</summary>
          <ul className="mt-2 space-y-1">
            {removed.map((c) => (
              <li key={c.id} className="flex items-center gap-3">
                <span>{c.name}</span>
                <IdButton id={c.id} action={confirmCompetitor} className="text-xs underline">Bring back</IdButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Status({ c, sync, connected }: { c: Row; sync: AdsSync | undefined; connected: boolean }) {
  if (c.lookup === "running") return <Working>Looking it up</Working>;
  if (c.lookup === "failed") return <Link href={`/ads/${c.id}`} className="text-red-700 underline">Lookup failed</Link>;
  if (openChoices(c.ads_competitor_identities).length > 0) return <Link href={`/ads/${c.id}`} className="text-amber-800 underline">Which one is it?</Link>;
  if (!connected && !sync?.last_ok_at) return <span className="text-zinc-400">Waiting for Meta to be connected</span>;
  if (!hasPage(c)) return <Link href={`/ads/${c.id}`} className="underline">No Facebook Page found</Link>;
  if (sync?.result === "error") return <span className="text-red-700">Last refresh failed</span>;
  if (sync?.last_ok_at) return <>Updated {ago(sync.last_ok_at)}</>;
  return <span className="text-zinc-400">No ads read yet</span>;
}
