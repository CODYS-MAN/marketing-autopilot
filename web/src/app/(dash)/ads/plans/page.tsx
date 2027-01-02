import { type AdDraft, type AdPlan, hasMoney, planBudget } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { LinkPending } from "@/components/link-pending";
import { Working } from "@/components/spinner";
import { requireBrand } from "@/lib/auth";
import { ago, country, num, planCountries } from "../format";
import { PlanForm } from "./forms";

type Row = Pick<AdPlan, "id" | "kind" | "top_ad" | "picked" | "market" | "audience" | "daily_budget" | "days" | "currency" | "running" | "last_error" | "analysed_at" | "chosen" | "created_at"> & { written_for: string | null; ad_drafts: Pick<AdDraft, "status">[] };

function Status({ p }: { p: Row }) {
  if (p.running) return <Working>{p.running === "analysis" ? "Reading ads" : p.running === "ideas" ? "Writing ads" : "Writing scripts"}</Working>;
  if (p.last_error) return <span className="text-red-700">Needs a look</span>;
  // A plan has one draft at most, but it comes as a list: the key between the tables has two columns.
  const draft = p.ad_drafts[0]?.status;
  if (draft === "created") return <>Draft in Meta Ads</>;
  if (draft === "ready") return <>Draft waits for approval</>;
  if (p.kind === "ads") return <>{p.picked ? `${p.picked.length} ${p.picked.length === 1 ? "ad" : "ads"} picked` : "Pick ads"}</>;
  if (p.chosen && p.written_for === String(p.chosen)) return <>Scripts ready</>;
  return <>{p.analysed_at ? "Choose a campaign" : "Not analysed yet"}</>;
}

export default async function PlansPage() {
  const { supabase, brand } = await requireBrand();
  const [plans, competitors] = await Promise.all([
    supabase.from("ad_plans").select("id, kind, top_ad, picked, market, audience, daily_budget, days, currency, running, last_error, analysed_at, chosen, created_at, written_for:scripts->>campaign, ad_drafts(status)").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(100).returns<Row[]>(),
    supabase.from("ads_competitors").select("id", { count: "exact", head: true }).eq("brand_id", brand.id).eq("status", "confirmed"),
  ]);
  const error = plans.error ?? competitors.error;
  if (error) throw new Error(error.message);
  const rows = plans.data ?? [];
  const last = rows[0];
  const currency = rows.find((p) => p.currency)?.currency ?? undefined;
  const missing = !brand.product_facts.trim() ? "brand" : !competitors.count ? "competitors" : null;
  const appLink = brand.app_store_url?.startsWith("https://apps.apple.com/") ? brand.app_store_url : null;

  return (
    <div className="space-y-6">
      {rows.some((p) => p.running) && <AutoRefresh ms={5000} />}
      {rows.length > 0 && (
        <section className="card">
          <ul className="divide-y divide-zinc-100">
            {rows.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <Link href={`/ads/plans/${p.id}`} className="font-medium hover:underline">{p.top_ad ? `Versions of an ad by ${p.top_ad.advertiser}, for ` : p.kind === "ads" && "Ad ideas for "}{country(p.market)}: {p.audience} <LinkPending /></Link>
                  <p className="text-xs text-zinc-500">{hasMoney(p) && `${num(planBudget(p))} ${p.currency} over ${p.days} days · `}{ago(p.created_at)}</p>
                </div>
                <span className="text-sm text-zinc-600"><Status p={p} /></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">New plan</h2>
          <p className="max-w-3xl text-sm text-zinc-500">Claude reads your competitors&rsquo; ads, works out what seems to work, and proposes three campaigns. You choose one and get the scripts for it. Only want a few ads? Use <Link href="/ads" className="underline">Suggest ads</Link> on the Competitors tab.</p>
        </div>
        {missing ? (
          <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            {missing === "brand" ? <>First describe your product in the <Link href="/brand" className="underline">brand kit</Link>.</> : <>First add your <Link href="/ads" className="underline">competitors</Link>. Direct rivals teach the most, and bigger apps of the same kind have more ads to read.</>}
          </p>
        ) : (
          // The next plan is mostly like the last one, so only what differs has to be typed.
          <PlanForm countries={planCountries()} plan={last ? { market: last.market, audience: last.audience, currency, app_store_url: appLink } : { app_store_url: appLink }} />
        )}
      </section>
    </div>
  );
}
