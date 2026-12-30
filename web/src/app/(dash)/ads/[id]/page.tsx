import {
  AD_FORMATS, type AdFormat, type AdPattern, adCountries, type AdsCompetitor, type AdsCounts, type AdsIdentity, type AdsSummary, type AdsSync, competitorAudiences, type CompetitorReachRow, type CompetitorTargetingRow, daysRunning,
  IDENTITY_KINDS, type IdentityKind, type LibraryAdRow, metaAdUrl, metaPageAdsUrl, openChoices, PLACEMENTS, tiktokLibraryCountries, tiktokLibraryUrl, totalReach,
} from "@ma/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { LinkPending } from "@/components/link-pending";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { chooseIdentity, deleteAd, lookUpAgain, removeCompetitor, removeIdentity } from "../actions";
import { AdDetailsForm, AddAdForm, IdentityForm, RefreshAdsButton } from "../forms";
import { ago, country, day, num, time } from "../format";
import { ConnectionNotice, loadConnection } from "../notices";
import { ReachNotes, ReachTable } from "../reach";

const PAGE_SIZE = 24;
const STATUSES = [{ key: "all", label: "All" }, { key: "running", label: "Running" }, { key: "past", label: "Past" }] as const;
const PLACES = ["facebook", "instagram", "tiktok"] as const;
const SORTS = [{ key: "longest", label: "Longest running" }, { key: "newest", label: "Newest" }] as const;

export default async function CompetitorPage({ params, searchParams }: PageProps<"/ads/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await searchParams;
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k][0] : sp[k]) ?? "";
  const q = {
    status: STATUSES.some((s) => s.key === one("status")) ? one("status") : "all",
    place: (PLACES as readonly string[]).includes(one("place")) ? one("place") : "",
    country: /^[A-Z]{2}$/.test(one("country")) ? one("country") : "",
    sort: one("sort") === "newest" ? "newest" : "longest",
    page: String(Math.max(1, Math.floor(Number(one("page"))) || 1)),
  };
  const ctx = await requireBrand();
  const { supabase, brand } = ctx;
  const { data: c, error: failed } = await supabase.from("ads_competitors").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<AdsCompetitor>();
  if (failed) throw new Error(failed.message);
  if (!c || c.status !== "confirmed") notFound();

  let ads = supabase.from("ads_library_ads").select("*", { count: "exact" }).eq("competitor_id", id);
  if (q.status !== "all") ads = ads.eq("active", q.status === "running");
  if (q.place) ads = ads.contains("placements", [q.place]);
  if (q.country) ads = ads.not(`reach_by_country->${q.country}`, "is", null);
  if (q.sort === "longest") ads = ads.order("active", { ascending: false });
  const from = (Number(q.page) - 1) * PAGE_SIZE;
  const [identities, list, counts, countries, sync, summary, jobs, connection, targeting, reach] = await Promise.all([
    supabase.from("ads_competitor_identities").select("*").eq("competitor_id", id).order("created_at").returns<AdsIdentity[]>(),
    ads.order("started_on", { ascending: q.sort === "longest", nullsFirst: false }).order("id").range(from, from + PAGE_SIZE - 1).returns<LibraryAdRow[]>(),
    supabase.from("ads_competitor_counts").select("*").eq("competitor_id", id).maybeSingle<AdsCounts>(),
    supabase.from("ads_competitor_countries").select("country, ads").eq("competitor_id", id).order("ads", { ascending: false }).returns<{ country: string; ads: number }[]>(),
    supabase.from("ads_library_sync_latest").select("*").eq("competitor_id", id).maybeSingle<AdsSync>(),
    supabase.from("ads_competitor_summaries").select("*").eq("competitor_id", id).maybeSingle<AdsSummary>(),
    supabase.from("jobs").select("type, run_at").in("type", ["ads_sync_library", "ads_summarize"]).eq("payload->>competitor_id", id).in("status", ["queued", "running"]).returns<{ type: string; run_at: string }[]>(),
    loadConnection(ctx),
    supabase.from("ads_competitor_targeting").select("*").eq("competitor_id", id).returns<CompetitorTargetingRow[]>(),
    supabase.from("ads_competitor_reach").select("*").eq("competitor_id", id).returns<CompetitorReachRow[]>(),
  ]);
  // A page number past the end is an empty list, not an error.
  const error = identities.error ?? (list.error?.code === "PGRST103" ? null : list.error) ?? counts.error ?? countries.error ?? sync.error ?? targeting.error ?? reach.error;
  if (error) throw new Error(error.message);

  const ids = identities.data ?? [];
  const pages = ids.filter((i) => i.kind === "facebook_page" && i.status === "confirmed");
  const tiktok = ids.find((i) => i.kind === "tiktok_advertiser" && i.status === "confirmed")?.external_id ?? c.name;
  const rows = list.data ?? [];
  const n = counts.data;
  const people = competitorAudiences([c], targeting.data ?? [], reach.data ?? []).filter((x) => x.reached || x.ages.length > 0);
  // eslint-disable-next-line react-hooks/purity -- a server component: rendered once per request
  const now = Date.now();
  const active = (jobs.data ?? []).filter((j) => new Date(j.run_at).getTime() <= now + 5000);
  const syncing = active.some((j) => j.type === "ads_sync_library");
  const summarizing = active.some((j) => j.type === "ads_summarize");
  const formats = (["image", "video", "carousel", "text", "unknown"] as const).map((f) => ({ f, n: n?.[f] ?? 0 })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  const longest = n?.oldest_running_start ? daysRunning({ started_on: n.oldest_running_start, stops_on: null, active: true, last_seen_at: sync.data?.last_ok_at ?? new Date(now).toISOString() }) : null;
  const href = (change: Partial<typeof q>) => {
    const next = { ...q, page: "1", ...change };
    return `/ads/${id}?${new URLSearchParams(Object.entries(next).filter(([, v]) => v))}`;
  };
  const chip = (on: boolean) => `rounded px-2 py-0.5 ${on ? "bg-indigo-600 text-white" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"}`;
  const filtered = q.status !== "all" || !!q.place || !!q.country;
  const total = list.count ?? 0;

  return (
    <div className="space-y-6">
      {(c.lookup === "running" || syncing || summarizing) && <AutoRefresh ms={5000} />}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/ads" className="text-sm text-zinc-500 hover:underline">← Competitors</Link>
          <h2 className="text-lg font-semibold">{c.name}</h2>
          {c.reason && <p className="max-w-3xl text-sm text-zinc-500">{c.reason}</p>}
        </div>
        <div className="flex items-start gap-2">
          {pages.length > 0 && <RefreshAdsButton id={id} busy={syncing} />}
          <form action={removeCompetitor}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="from" value="competitor" />
            <SubmitButton>Remove</SubmitButton>
          </form>
        </div>
      </div>

      <ConnectionNotice ctx={ctx} connection={connection} />
      {c.lookup === "running" && <Working className="text-sm text-zinc-600">Finding the website, Facebook Page and TikTok advertiser. This takes a few minutes.</Working>}
      {c.lookup === "failed" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
          <p>The lookup failed: {c.lookup_error}</p>
          <form action={lookUpAgain}>
            <input type="hidden" name="id" value={id} />
            <SubmitButton>Try again</SubmitButton>
          </form>
        </div>
      )}

      <section className="grid gap-4 md:grid-cols-3">
        {(Object.keys(IDENTITY_KINDS) as IdentityKind[]).map((kind) => (
          <Identity key={kind} kind={kind} competitorId={id} ids={ids.filter((i) => i.kind === kind)} looking={c.lookup === "running"} />
        ))}
      </section>

      {n?.has_sample && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">These are made-up sample ads for trying the page. The first real refresh replaces them.</p>}
      {sync.data?.result === "error" && <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">The last refresh failed: {sync.data.note} {sync.data.last_ok_at && "You see the ads from the one before."}</p>}
      {sync.data?.result === "partial" && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Not everything could be read. {sync.data.note}</p>}

      {n && n.ads > 0 && (
        <section className="card space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-semibold">What the ads have in common</h3>
            {summarizing && <Working className="text-xs text-zinc-500">Reading the ads</Working>}
          </div>
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div><dt className="text-zinc-500">Ads</dt><dd>{num(n.running)} running, {num(n.ads - n.running)} past</dd></div>
            <div><dt className="text-zinc-500">Formats</dt><dd>{formats.map((x) => `${x.f === "unknown" ? "Not known" : AD_FORMATS[x.f as AdFormat]} ${num(x.n)}`).join(" · ")}</dd></div>
            <div><dt className="text-zinc-500">Longest running</dt><dd>{longest ? `${num(longest)} days` : "Not known"}</dd></div>
          </dl>
          <div className="grid gap-4 md:grid-cols-2">
            <Patterns title="Angles" points={summary.data?.angles} />
            <Patterns title="Offers" points={summary.data?.offers} />
          </div>
          {summary.data?.last_error && <p className="text-sm text-red-700">Reading the ads failed: {summary.data.last_error}</p>}
          <p className="help">
            {summary.data?.written_at ? `Written by Claude from ${summary.data.ads_read} ad${summary.data.ads_read === 1 ? "" : "s"}. ` : ""}An ad that runs for a long time is a hint that it works, not proof.
          </p>
        </section>
      )}

      {people.length > 0 && (
        <section className="card space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-semibold">Who the ads are for</h3>
            <Link href="/ads/audiences" className="text-sm underline">Compare all competitors</Link>
          </div>
          <ReachTable rows={people} countries={new Map([[id, (countries.data ?? []).map((x) => x.country)]])} />
          <ReachNotes />
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">Ads <span className="font-normal text-zinc-400">{num(total)}</span></h3>
          {pages.length > 0 && sync.data?.last_ok_at && <p className="text-xs text-zinc-500" title={`${day(sync.data.last_ok_at)}, ${time(sync.data.last_ok_at)}`}>Meta ads updated {ago(sync.data.last_ok_at)}</p>}
        </div>
        {n && n.ads > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <div className="flex gap-1">{STATUSES.map((s) => <Link key={s.key} href={href({ status: s.key })} className={chip(q.status === s.key)}>{s.label} <LinkPending /></Link>)}</div>
            <div className="flex gap-1">
              <Link href={href({ place: "" })} className={chip(!q.place)}>Everywhere <LinkPending /></Link>
              {PLACES.map((p) => <Link key={p} href={href({ place: p })} className={chip(q.place === p)}>{PLACEMENTS[p]} <LinkPending /></Link>)}
            </div>
            <div className="flex gap-1">{SORTS.map((s) => <Link key={s.key} href={href({ sort: s.key })} className={chip(q.sort === s.key)}>{s.label} <LinkPending /></Link>)}</div>
            {(countries.data ?? []).length > 0 && (
              <details className="relative">
                <summary className={`cursor-pointer list-none ${chip(!!q.country)}`}>{q.country ? country(q.country) : "All countries"} ▾</summary>
                <div className="absolute right-0 z-10 mt-1 max-h-72 w-56 overflow-y-auto rounded-md border border-zinc-200 bg-white p-1 shadow-lg sm:left-0 sm:right-auto">
                  <Link href={href({ country: "" })} className="block rounded px-2 py-1 hover:bg-zinc-100">All countries</Link>
                  {(countries.data ?? []).map((x) => (
                    <Link key={x.country} href={href({ country: x.country })} className="flex justify-between rounded px-2 py-1 hover:bg-zinc-100">
                      <span>{country(x.country)}</span><span className="text-zinc-400">{num(x.ads)}</span>
                    </Link>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {rows.length > 0 ? (
          <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{rows.map((a) => <AdCard key={a.id} ad={a} />)}</ul>
        ) : (
          <div className="card text-sm text-zinc-600">
            {syncing ? <Working>Reading the ads from Meta</Working>
              : filtered || from > 0 ? <>No ads match. <Link href={`/ads/${id}`} className="underline">Show all</Link></>
              : pages.length === 0 ? "No ads yet. Set the Facebook Page above to read Meta ads, or add ads by hand."
              : sync.data?.last_ok_at ? <>No ads that reached the EU, the UK or Brazil in the past year. They may still advertise elsewhere.</>
              : "No ads read yet."}
          </div>
        )}
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-center gap-3 text-sm">
            {from > 0 && <Link href={href({ page: String(Number(q.page) - 1) })} className="btn">Previous <LinkPending /></Link>}
            <span className="text-zinc-500">{num(Math.min(from + 1, total))}–{num(Math.min(from + PAGE_SIZE, total))} of {num(total)}</span>
            {from + PAGE_SIZE < total && <Link href={href({ page: String(Number(q.page) + 1) })} className="btn">Next <LinkPending /></Link>}
          </div>
        )}
      </section>

      <section className="card space-y-2 text-sm">
        <h3 className="font-semibold">TikTok ads</h3>
        <p className="max-w-3xl text-zinc-600">
          TikTok doesn&rsquo;t offer its ad data for this use, so nothing is read automatically. Look up &ldquo;{tiktok}&rdquo; in its public library, then add the ads worth keeping.
        </p>
        <p className="flex flex-wrap gap-3">
          {tiktokLibraryCountries((countries.data ?? []).map((x) => x.country)).map((code) => (
            <a key={code} href={tiktokLibraryUrl(tiktok, code)} target="_blank" rel="noreferrer" className="underline">{country(code)} ↗</a>
          ))}
        </p>
        <details>
          <summary className="cursor-pointer font-medium">Add an ad by hand</summary>
          <AddAdForm competitorId={id} />
        </details>
      </section>
    </div>
  );
}

function Patterns({ title, points }: { title: string; points: AdPattern[] | undefined }) {
  return (
    <div className="text-sm">
      <h4 className="font-medium">{title}</h4>
      {points && points.length > 0 ? (
        <ul className="mt-1 list-disc space-y-1 pl-5">
          {points.map((p) => <li key={p.point}>{p.point} <span className="text-zinc-400">({p.ad_ids.length} ad{p.ad_ids.length === 1 ? "" : "s"})</span></li>)}
        </ul>
      ) : (
        <p className="mt-1 text-zinc-400">{points ? "None found." : "Not read yet."}</p>
      )}
    </div>
  );
}

function identityUrl(kind: IdentityKind, value: string): string | null {
  return kind === "website" ? `https://${value}` : kind === "facebook_page" ? metaPageAdsUrl(value) : null;
}

function Identity({ kind, competitorId, ids, looking }: { kind: IdentityKind; competitorId: string; ids: AdsIdentity[]; looking: boolean }) {
  const confirmed = ids.filter((i) => i.status === "confirmed");
  const choose = openChoices(ids).length > 0;
  const label = (i: AdsIdentity) => (kind === "facebook_page" ? i.name || `Page ${i.external_id}` : i.external_id);
  const linked = (i: AdsIdentity) => {
    const url = identityUrl(kind, i.external_id);
    return url ? <a href={url} target="_blank" rel="noreferrer" className="break-all underline">{label(i)}</a> : <span className="break-all">{label(i)}</span>;
  };
  const pick = (id: string | null, text: string, className = "btn") => (
    <form action={chooseIdentity}>
      <input type="hidden" name="competitor_id" value={competitorId} />
      <input type="hidden" name="kind" value={kind} />
      {id && <input type="hidden" name="id" value={id} />}
      <SubmitButton className={className}>{text}</SubmitButton>
    </form>
  );
  return (
    <div className={`card space-y-2 text-sm ${choose ? "border-amber-300" : ""}`}>
      <h3 className="font-semibold">{IDENTITY_KINDS[kind]}</h3>
      {confirmed.map((i) => (
        <div key={i.id} className="space-y-0.5">
          <div className="flex items-start justify-between gap-2">
            {linked(i)}
            <form action={removeIdentity}>
              <input type="hidden" name="id" value={i.id} />
              <SubmitButton className="text-xs text-zinc-500 underline">Wrong</SubmitButton>
            </form>
          </div>
          {!i.confirmed_by && <p className="text-xs text-zinc-500">Matched automatically. {i.evidence}</p>}
        </div>
      ))}
      {choose && (
        <>
          <p className="text-amber-800">Which one is it?</p>
          <ul className="space-y-2">
            {ids.filter((i) => i.status === "candidate").map((i) => (
              <li key={i.id} className="flex items-start justify-between gap-2">
                <div>{linked(i)}<p className="text-xs text-zinc-500">{i.evidence}</p></div>
                {pick(i.id, "This one")}
              </li>
            ))}
          </ul>
          {pick(null, "None of these", "text-xs text-zinc-500 underline")}
        </>
      )}
      {confirmed.length === 0 && !choose && <p className="text-zinc-400">{looking ? "Searching…" : "Not found"}</p>}
      {!looking && (
        <details>
          <summary className="cursor-pointer text-xs text-zinc-500">{confirmed.length ? (kind === "facebook_page" ? "Add another" : "Change") : "Enter it yourself"}</summary>
          <div className="mt-2"><IdentityForm competitorId={competitorId} kind={kind} /></div>
        </details>
      )}
    </div>
  );
}

function AdCard({ ad }: { ad: LibraryAdRow }) {
  const days = daysRunning(ad);
  const reach = totalReach(ad);
  const where = adCountries(ad);
  const url = ad.provider === "meta_ad_library" ? metaAdUrl(ad.external_id) : ad.link_url;
  const unknown = ad.provider === "meta_ad_library" ? "Meta doesn’t say" : "—";
  const fact = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-3"><dt className="shrink-0 text-zinc-500">{label}</dt><dd className="text-right">{value}</dd></div>
  );
  return (
    <li className="card flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className={`rounded-full px-2 py-0.5 font-medium ${ad.active ? "bg-emerald-100 text-emerald-800" : "bg-zinc-100 text-zinc-600"}`}>{ad.active ? "Running" : "Past"}</span>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">{ad.format ? AD_FORMATS[ad.format] : "Format not known"}</span>
        {ad.provider !== "meta_ad_library" && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">{ad.provider === "sample" ? "Sample" : "Added by hand"}</span>}
      </div>
      <div className="space-y-1">
        <p className="line-clamp-6 whitespace-pre-line break-words">{ad.bodies[0] ?? <span className="text-zinc-400">No text</span>}</p>
        {ad.link_titles[0] && <p className="break-words font-medium">{ad.link_titles[0]}</p>}
        {(ad.bodies.length > 1 || (ad.bodies[0]?.length ?? 0) > 240) && (
          <details className="text-xs text-zinc-500">
            <summary className="cursor-pointer">{ad.bodies.length > 1 ? `All ${ad.bodies.length} versions` : "Full text"}</summary>
            {ad.bodies.map((b, i) => <p key={i} className="mt-2 whitespace-pre-line break-words">{b}</p>)}
          </details>
        )}
      </div>
      <dl className="mt-auto space-y-1 text-xs">
        {fact("First shown", ad.started_on ? day(ad.started_on) : "—")}
        {fact("Days running", days ? num(days) : "Not known")}
        {fact("Where", ad.placements.map((p) => PLACEMENTS[p] ?? p).join(", ") || "—")}
        {fact("Countries", where.length ? <span title={where.map((x) => `${country(x)}${ad.reach_by_country[x] == null ? "" : ` ${num(ad.reach_by_country[x])}`}`).join("\n")}>{where.slice(0, 3).map(country).join(", ")}{where.length > 3 ? ` +${where.length - 3}` : ""}</span> : "—")}
        {fact("Reach", reach === null ? "—" : <span title="People reached in the EU, the UK and Brazil, estimated by Meta">{num(reach)}</span>)}
        {ad.hook && fact("First seconds", ad.hook)}
        {fact("Button", ad.cta || unknown)}
        {fact("Landing page", ad.landing_url ? <a href={ad.landing_url} target="_blank" rel="noreferrer" className="break-all underline">{ad.landing_url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}</a> : unknown)}
        {ad.link_captions[0] && fact("Text on the link", ad.link_captions[0])}
      </dl>
      <div className="flex flex-wrap items-start justify-between gap-2 text-xs">
        {url ? <a href={url} target="_blank" rel="noreferrer" className="underline">{ad.provider === "meta_ad_library" ? "See the picture or video ↗" : "Open the ad ↗"}</a> : <span />}
        {ad.provider === "manual" && (
          <form action={deleteAd}>
            <input type="hidden" name="id" value={ad.id} />
            <SubmitButton className="text-zinc-500 underline">Delete</SubmitButton>
          </form>
        )}
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-zinc-500">Edit button and landing page</summary>
        <AdDetailsForm ad={ad} />
      </details>
    </li>
  );
}
