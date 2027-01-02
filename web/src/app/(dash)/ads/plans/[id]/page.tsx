import { type AdDraft, type AdDraftObject, type AdPlan, draftLocked, hasMoney, libraryLinks, planBudget, shortName, toWatch } from "@ma/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { isOwner } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";
import { country, day, num, planCountries } from "../../format";
import { loadConnection } from "../../notices";
import { AnalyseAgainForm, DeletePlanForm, PlanForm, WriteIdeasForm } from "../forms";
import { AnalysisSection, CampaignSection, WatchSection } from "./analysis";
import { DraftSection } from "./draft";
import { IdeasSection, PickSection } from "./ideas";
import { ScriptsSection } from "./scripts";

type Rival = { id: string; name: string; status: string; ads_competitor_identities: { kind: string; external_id: string; status: string }[] };

export default async function PlanPage({ params, searchParams }: PageProps<"/ads/plans/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await searchParams;
  const ctx = await requireBrand();
  const { supabase, brand } = ctx;
  const [found, draftRow, objectRows, rivals, connection, owner] = await Promise.all([
    supabase.from("ad_plans").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<AdPlan>(),
    supabase.from("ad_drafts").select("*").eq("plan_id", id).maybeSingle<AdDraft>(),
    supabase.from("ad_draft_objects").select("*").eq("plan_id", id).returns<AdDraftObject[]>(),
    supabase.from("ads_competitors").select("id, name, status, ads_competitor_identities(kind, external_id, status)").eq("brand_id", brand.id).in("status", ["confirmed", "suggested"]).order("created_at").returns<Rival[]>(),
    loadConnection(ctx, "meta_ads"),
    isOwner(ctx),
  ]);
  const error = found.error ?? draftRow.error ?? objectRows.error ?? rivals.error;
  if (error) throw new Error(error.message);
  const plan = found.data;
  if (!plan) notFound();
  const { analysis } = plan;
  const draft = draftRow.data;
  const objects = objectRows.data ?? [];
  const locked = draftLocked(draft, objects);
  const busy = !!plan.running;
  // Scripts of a campaign chosen earlier would only confuse.
  const scripts = !busy && plan.scripts && plan.scripts.campaign === plan.chosen ? plan.scripts : null;
  const suggested = (rivals.data ?? []).filter((r) => r.status === "suggested").length;

  const watch = analysis && !locked ? toWatch(analysis.messages) : [];
  const hooks = watch.length
    ? await supabase.from("ads_library_ads").select("id, hook").in("id", watch.map((w) => w.ad.id)).returns<{ id: string; hook: string }[]>()
    : { data: [], error: null };
  if (hooks.error) throw new Error(hooks.error.message);
  const hookOf = new Map((hooks.data ?? []).map((h) => [h.id, h.hook]));

  const confirmed = (rivals.data ?? []).filter((r) => r.status === "confirmed");
  const pageOf = (r: Rival) => r.ads_competitor_identities.find((i) => i.kind === "facebook_page" && i.status === "confirmed")?.external_id;
  const links = libraryLinks(plan.market, confirmed.flatMap((r) => { const page_id = pageOf(r); return page_id ? [{ name: shortName(r.name), page_id }] : []; }));
  const searches = confirmed.filter((r) => !pageOf(r)).map((r) => ({ name: shortName(r.name), url: links.metaSearch(shortName(r.name)) }));

  const list = plan.kind === "ads";
  const ideas = plan.ideas ?? [];
  const money = hasMoney(plan) ? plan : null;
  // What the workspace entered before doesn't have to be typed again; budget and days are decided each time.
  const earlier = list && !plan.picked
    ? await supabase.from("ad_plans").select("currency, app_store_url, ad_account_id").eq("brand_id", brand.id).not("currency", "is", null).order("created_at", { ascending: false }).limit(1).returns<Pick<AdPlan, "currency" | "app_store_url" | "ad_account_id">[]>()
    : { data: [], error: null };
  if (earlier.error) throw new Error(earlier.error.message);
  const before = earlier.data?.[0];
  const appLink = brand.app_store_url?.startsWith("https://apps.apple.com/") ? brand.app_store_url : null;
  const toPick: AdPlan = plan.picked ? plan : { ...plan, currency: before?.currency ?? null, ad_account_id: before?.ad_account_id ?? null, app_store_url: before?.app_store_url ?? appLink };
  const watchSection = analysis && (
    <WatchSection
      videos={watch.map((w) => ({ id: w.ad.id, url: w.ad.url, competitor: w.message.competitor, text: w.message.text, hook: hookOf.get(w.ad.id) ?? "", gone: !hookOf.has(w.ad.id) })).filter((w) => !w.gone)}
      market={country(plan.market)} pages={links.meta} searches={searches} videosOf={confirmed.map((r) => ({ name: shortName(r.name), url: links.tiktokSearch(shortName(r.name)) }))} tiktok={links.tiktok}
    />
  );
  const basedOn = plan.top_ad ? (
    <p className="help">
      Made from <a href={plan.top_ad.watch} target="_blank" rel="noreferrer" className="underline">one ad by {plan.top_ad.advertiser} ↗</a>{plan.top_ad.seen ? " and what you wrote about its video" : ". Nobody described its video, so the scripts follow only its text"}. They take over the idea, not its words or pictures.
    </p>
  ) : analysis && (
    <p className="help">
      Based on {num(analysis.read.ads)} ads of {analysis.read.competitors} competitors{analysis.read.in_market > 0 && `, ${num(analysis.read.in_market)} of them shown in ${country(plan.market)}`}{analysis.read.from && analysis.read.to ? `, started between ${day(analysis.read.from)} and ${day(analysis.read.to)}` : ""}. What competitors spend and earn isn&rsquo;t public, so what works is a conclusion, not a fact.
    </p>
  );
  const rivalsWait = suggested > 0 && <p className="text-sm"><Link href="/ads" className="underline">{suggested === 1 ? "1 suggested competitor waits" : `${suggested} suggested competitors wait`} for your decision</Link>. Confirm the direct rivals, then {list ? "suggest ads" : "analyse"} again.</p>;
  const deletable = !draft || !["approved", "created", "failed"].includes(draft.status);
  const draftSection = <DraftSection plan={plan} number={list ? (locked ? 2 : 3) : 4} brand={brand.name} draft={draft} objects={objects} connection={connection} owner={owner} />;

  return (
    <div className="space-y-6">
      {(busy || draft?.status === "checking" || draft?.status === "approved") && <AutoRefresh ms={5000} />}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href="/ads/plans" className="text-sm text-zinc-500 hover:underline">← Plans</Link>
          <h2 className="text-lg font-semibold">{plan.top_ad ? `Our versions of an ad by ${plan.top_ad.advertiser}, for ` : list && "Ad ideas for "}{country(plan.market)}: {plan.audience}</h2>
          <p className="text-sm text-zinc-500">
            {(!list || money) && <>Aged {plan.age_min} to {plan.age_max} · </>}
            {money && <>{num(money.daily_budget)} {money.currency} a day for {money.days} days, {num(planBudget(money))} {money.currency} at most</>}
            {plan.analysed_at && <>{money && " · "}{plan.top_ad ? (money ? "written" : "Written") : list ? (money ? "competitors read" : "Competitors read") : "analysed"} {day(plan.analysed_at)}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {(list ? ideas.length > 0 : analysis) && <a href={`/ads/plans/${id}/text`} className="btn" download>Download</a>}
          {!list && !locked && !busy && analysis && <AnalyseAgainForm id={id} />}
        </div>
      </div>

      {typeof sp.error === "string" && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{sp.error}</p>}
      {plan.running === "analysis" && <p className="card text-sm text-zinc-600"><Working>Reading your competitors&rsquo; ads and searching the web. This takes a few minutes, and you can leave this page.</Working></p>}
      {plan.running === "ideas" && <p className="card text-sm text-zinc-600"><Working>{plan.top_ad && !ideas.length ? <>Writing three scripts of your own on the idea of this ad. This takes a minute or two.</> : !analysis ? <>Reading your competitors&rsquo; ads and searching the web, then writing the scripts. This takes a few minutes, and you can leave this page.</> : ideas.length ? <>Writing more ads. They appear at the end of the list in a minute or two.</> : <>Choosing ideas and writing the scripts. This takes a minute or two.</>}</Working></p>}
      {!busy && plan.last_error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
          <p className="max-w-3xl">{list ? "The ads weren't written" : analysis && plan.chosen && !scripts ? "The scripts weren't written" : "The analysis didn't work"}: {plan.last_error}</p>
          {list ? !ideas.length && <WriteIdeasForm id={id} label="Try again" /> : !analysis && <AnalyseAgainForm id={id} label="Try again" />}
        </div>
      )}
      {!busy && !plan.last_error && (list ? !ideas.length : !analysis) && (
        <div className="card flex flex-wrap items-center justify-between gap-3 text-sm">
          <p>{list ? "The ads haven\u2019t been written yet." : "The analysis hasn\u2019t started yet."}</p>
          {list ? <WriteIdeasForm id={id} label="Suggest ads" /> : <AnalyseAgainForm id={id} label="Analyse competitors" />}
        </div>
      )}

      {list && analysis && ideas.length > 0 && (
        <>
          <section className="card space-y-2">
            {analysis.summary && <p className="max-w-3xl whitespace-pre-line text-sm">{analysis.summary}</p>}
            {basedOn}
            {rivalsWait}
          </section>
          <IdeasSection plan={plan} a={analysis} ideas={ideas} busy={busy} locked={locked} />
          {!locked && <PickSection plan={toPick} />}
          {draftSection}
          <details>
            <summary className="cursor-pointer text-sm font-semibold">{plan.top_ad ? "Their ad" : "What competitors do"}, and what we couldn&rsquo;t check</summary>
            <div className="mt-4 space-y-6">
              <AnalysisSection a={analysis} brand={brand.name} title={plan.top_ad ? `The ad by ${plan.top_ad.advertiser}` : "What competitors do"} patterns={plan.top_ad ? "What we take over" : undefined} />
              {watchSection}
            </div>
          </details>
          {deletable && <DeletePlanForm id={id} list />}
        </>
      )}
      {!list && analysis && (
        <>
          <section className="card space-y-2">
            <h3 className="font-semibold">Summary</h3>
            <p className="max-w-3xl whitespace-pre-line text-sm">{analysis.summary}</p>
            {basedOn}
            {rivalsWait}
          </section>
          <AnalysisSection a={analysis} brand={brand.name} />
          {watchSection}
          {money && <CampaignSection a={analysis} plan={{ id, chosen: plan.chosen, budget: planBudget(money), currency: money.currency }} busy={busy} locked={locked} written={!!scripts} />}
        </>
      )}
      {plan.running === "scripts" && <p className="card text-sm text-zinc-600"><Working>Writing the scripts. This takes a few minutes, and you can leave this page.</Working></p>}
      {!list && scripts && (
        <>
          <ScriptsSection s={scripts} />
          {draftSection}
        </>
      )}

      {!list && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-semibold">Details of this plan</summary>
          <div className="mt-4 space-y-6">
            {locked ? <p className="text-zinc-600">This plan is in Meta Ads, so its details can&rsquo;t change here any more. Start a new plan for other ideas.</p> : <PlanForm countries={planCountries()} plan={plan} id={id} />}
            {deletable && <DeletePlanForm id={id} />}
          </div>
        </details>
      )}
      {list && !ideas.length && !busy && <DeletePlanForm id={id} list />}
    </div>
  );
}

