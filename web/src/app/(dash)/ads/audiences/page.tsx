import { type AdMessage, type AdPlan, agesWords, type AppUsers, type AudienceIdea, type AudienceIdeasRow, AUDIENCE_BASIS, competitorAudiences, type CompetitorReachRow, type CompetitorTargetingRow, sawFor, shortName, sizeWords, type TopAdsRow, USER_KINDS } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { requireBrand } from "@/lib/auth";
import { country, day, planCountries } from "../format";
import { AdLinks, CONFIDENCE } from "../plans/[id]/analysis";
import { ReachNotes, ReachTable } from "../reach";
import { AddAudienceForm, AdsForAudienceForm, ReadAgainForm, SuggestAudiencesForm, TopAdsForm } from "./forms";
import { type SearchJob, TopAdsResults } from "./top-ads";

export default async function AdsAudiencesPage() {
  const { supabase, brand } = await requireBrand();
  const [competitors, targeting, reach, places, ideas, plans, ours, tops, jobs, searchJobs] = await Promise.all([
    supabase.from("ads_competitors").select("id, name").eq("brand_id", brand.id).eq("status", "confirmed").order("created_at").limit(500).returns<{ id: string; name: string }[]>(),
    supabase.from("ads_competitor_targeting").select("*").eq("brand_id", brand.id).returns<CompetitorTargetingRow[]>(),
    supabase.from("ads_competitor_reach").select("*").eq("brand_id", brand.id).returns<CompetitorReachRow[]>(),
    supabase.from("ads_competitor_countries").select("competitor_id, country, ads").order("ads", { ascending: false }).returns<{ competitor_id: string; country: string; ads: number }[]>(),
    supabase.from("ads_audience_ideas").select("*").eq("brand_id", brand.id).maybeSingle<AudienceIdeasRow>(),
    supabase.from("ad_plans").select("market").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(1).returns<Pick<AdPlan, "market">[]>(),
    supabase.from("audiences").select("name").eq("brand_id", brand.id).returns<{ name: string }[]>(),
    supabase.from("ads_top_ads").select("*").eq("brand_id", brand.id).returns<TopAdsRow[]>(),
    supabase.from("jobs").select("id").eq("type", "ads_sync_library").eq("payload->>brand_id", brand.id).in("status", ["queued", "running"]).limit(1).returns<{ id: number }[]>(),
    supabase.from("jobs").select("payload, progress").eq("type", "ads_find_top_ads").eq("payload->>brand_id", brand.id).in("status", ["queued", "running"]).returns<SearchJob[]>(),
  ]);
  const error = competitors.error ?? targeting.error ?? reach.error ?? places.error ?? ideas.error ?? plans.error ?? ours.error ?? tops.error;
  if (error) throw new Error(error.message);

  const all = competitorAudiences(competitors.data ?? [], targeting.data ?? [], reach.data ?? []);
  const known = all.filter((c) => c.reached || c.ages.length > 0).sort((a, b) => (b.reached?.total ?? 0) - (a.reached?.total ?? 0));
  const silent = all.filter((c) => !known.includes(c));
  const countries = new Map<string, string[]>();
  for (const p of places.data ?? []) countries.set(p.competitor_id, [...(countries.get(p.competitor_id) ?? []), p.country]);
  // In the order of the table; one that has left it since comes last.
  const place = (id: string) => (known.findIndex((c) => c.competitor_id === id) + 1) || known.length + 1;
  const reading = (jobs.data ?? []).length > 0;
  const old = known.some((c) => !(reach.data ?? []).some((r) => r.competitor_id === c.competitor_id));
  const running = ideas.data?.running ?? false;
  const result = ideas.data?.result ?? null;
  const market = plans.data?.[0]?.market ?? null;
  const names = new Set((ours.data ?? []).map((a) => a.name));
  const top = tops.data ?? [];
  const searching = (n: number, kind: string) => top.some((t) => t.audience === n && t.kind === kind && t.running);

  return (
    <div className="space-y-6">
      {(running || reading || top.some((t) => t.running)) && <AutoRefresh ms={5000} />}
      <section className="card space-y-4">
        <h2 className="font-semibold">Who competitors target</h2>
        {known.length === 0 ? (
          <p className="text-sm text-zinc-600">{reading ? <Working>Reading their ads</Working> : <>Nothing to show yet. Add competitors and their Facebook Pages on the <Link href="/ads" className="underline">Competitors</Link> tab.</>}</p>
        ) : (
          <>
            <ReachTable rows={known} countries={countries} links />
            {reading ? <Working className="text-sm text-zinc-600">Reading their ads again</Working> : old && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-600">
                <p>The ages are missing for some, because their ads were read before this page existed.</p>
                <ReadAgainForm />
              </div>
            )}
            {silent.length > 0 && <p className="text-sm text-zinc-600">Nothing known about {silent.map((c) => c.competitor).join(", ")}.</p>}
            <ReachNotes />
          </>
        )}
        {known.length > 0 && !result && (
          <div className="space-y-2 border-t border-zinc-100 pt-4 text-sm">
            <h3 className="font-medium">Who their users are</h3>
            {running ? <Working className="text-zinc-600">Reading App Store reviews and the text of the ads</Working>
              : <p className="text-zinc-600">Not known yet. Click <span className="font-medium">Suggest audiences</span> below: Claude then reads what users say about themselves in App Store reviews, and whom the ads speak to.</p>}
          </div>
        )}
        {result?.users && <Users users={result.users} silent={(competitors.data ?? []).filter((c) => !result.users!.some((u) => u.competitor_id === c.id && u.traits.length > 0)).map((c) => shortName(c.name))} />}
        {result && result.speaks_to.length > 0 && (
          <div className="space-y-2 border-t border-zinc-100 pt-4 text-sm">
            <h3 className="font-medium">Who their ads speak to</h3>
            <dl className="space-y-3">
              {[...result.speaks_to].sort((a, b) => place(a.competitor_id) - place(b.competitor_id)).map((s) => (
                <div key={s.competitor_id} className="sm:grid sm:grid-cols-[9rem_1fr] sm:gap-3">
                  <dt className="font-medium">{s.competitor}</dt>
                  <dd>
                    <ul className="space-y-1">
                      {s.groups.map((g) => (
                        <li key={g.who}>{g.who.charAt(0).toUpperCase() + g.who.slice(1)} <span className="text-xs text-zinc-500">{g.messages.map((n) => result.messages[n - 1]).filter((m): m is AdMessage => !!m).map((m, i) => <span key={m.n}>{i > 0 && ", "}<AdLinks m={{ ...m, examples: m.examples.slice(0, 1) }} label={`ad ${i + 1}`} /></span>)}</span></li>
                      ))}
                    </ul>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="help">Claude&rsquo;s reading of the text of their ads{ideas.data?.written_at && `, ${day(ideas.data.written_at)}`}. The videos themselves aren&rsquo;t part of it.</p>
          </div>
        )}
      </section>

      <section className="card space-y-3">
        <div>
          <h2 className="font-semibold">Audiences for your ads</h2>
          <p className="max-w-3xl text-sm text-zinc-500">Claude compares who uses similar apps with what {brand.name} does. It suggests who your ads could be for, and which interests to choose for them in Meta.</p>
        </div>
        {!brand.product_facts.trim() ? <p className="text-sm">First describe your product in the <Link href="/brand" className="underline">brand kit</Link>.</p>
          : known.length === 0 && !result ? <p className="text-sm text-zinc-600">This needs the ads of at least one competitor.</p>
          : running ? <Working className="text-sm text-zinc-600">Reading reviews and ads, then choosing audiences and interests. This takes about two minutes.</Working>
          : (
            <>
              {old && <p className="text-sm text-zinc-600">{reading ? "Wait until their ads have been read" : <>First click <span className="font-medium">Read their ads again</span> above</>}, so the suggestions can use the ages too.</p>}
              <SuggestAudiencesForm again={!!result} />
            </>
          )}
        {!running && ideas.data?.last_error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">That didn&rsquo;t work: {ideas.data.last_error}</p>}
        {result?.summary && <p className="max-w-3xl text-sm">{result.summary}</p>}
        {result?.interests_note && <p className="max-w-3xl text-sm text-zinc-600">No interests this time. {result.interests_note}</p>}
      </section>

      {result && (
        <ol className="space-y-4">
          {result.audiences.map((a) => (
            <Suggestion key={a.n} a={a} messages={result.messages} users={result.users ?? []} added={names.has(a.name)} found={<TopAdsResults a={a} rows={top} jobs={searchJobs.data ?? []} market={market} countries={planCountries()} />}>
              <AdsForAudienceForm a={a} market={market} countries={planCountries()} />
              {!running && !searching(a.n, "any") && <TopAdsForm a={a} kind="any" label="Find top rated ad" />}
              {!running && !searching(a.n, "ai") && <TopAdsForm a={a} kind="ai" label="Find top rated AI ad" />}
            </Suggestion>
          ))}
        </ol>
      )}
      {result && market && <p className="text-xs text-zinc-500">Ads are suggested for {country(market)}, the country of your last plan. You can change it on the <Link href="/ads" className="underline">Competitors</Link> tab.</p>}
    </div>
  );
}

/** What reviewers say about themselves, app by app. */
function Users({ users, silent }: { users: AppUsers[]; silent: string[] }) {
  const known = users.filter((u) => u.traits.length > 0);
  return (
    <div className="space-y-4 border-t border-zinc-100 pt-4 text-sm">
      <h3 className="font-medium">Who their users are</h3>
      {known.map((u) => (
        <div key={u.app} className="space-y-2">
          <h4 className="font-medium">{u.app} <span className="font-normal text-zinc-500">{u.reviews} App Store reviews read</span></h4>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
            {(Object.keys(USER_KINDS) as (keyof typeof USER_KINDS)[]).map((kind) => {
              const traits = u.traits.filter((t) => t.kind === kind);
              return traits.length > 0 && (
                <div key={kind}>
                  <dt className="text-xs font-medium text-zinc-500">{USER_KINDS[kind]}</dt>
                  <dd>
                    <ul className="mt-1 space-y-2">
                      {traits.map((t) => (
                        <li key={t.n}>
                          {t.what.charAt(0).toUpperCase() + t.what.slice(1)} <span className="whitespace-nowrap text-xs text-zinc-500">{t.reviews} reviews</span>
                          <p className="text-xs text-zinc-500">&ldquo;{t.quote}&rdquo;</p>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ))}
      {silent.length > 0 && <p className="text-zinc-600">Too few reviews to say who uses {new Intl.ListFormat("en", { type: "disjunction" }).format(silent)}.</p>}
      <p className="help">From public reviews in the US, the UK, Canada and Australia of the last three years. Few people write reviews, so take this as a hint, not as a share of all users.</p>
    </div>
  );
}

function Suggestion({ a, messages, users, added, found, children }: { a: AudienceIdea; messages: AdMessage[]; users: AppUsers[]; added: boolean; found: React.ReactNode; children: React.ReactNode }) {
  const saw = sawFor(a.messages, messages);
  const say = users.flatMap((u) => u.traits.filter((t) => a.users?.includes(t.n)).map((t) => ({ ...t, app: u.app })));
  return (
    <li className="card space-y-3 text-sm">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold">{a.n}. {a.name}</h3>
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">{a.age_min === 18 && a.age_max === 65 ? "All adults" : agesWords(a.age_min, a.age_max)}</span>
        </div>
        <p className="max-w-3xl">{a.who}</p>
        {a.ours && a.ours !== a.name && <p className="text-xs text-zinc-500">A sharper version of your audience &ldquo;{a.ours}&rdquo;</p>}
      </div>
      <dl className="grid gap-3 md:grid-cols-2">
        <div className="space-y-3">
          <div><dt className="text-xs font-medium text-zinc-500">What to tell them</dt><dd className="mt-0.5">{a.message}</dd></div>
          <div><dt className="text-xs font-medium text-zinc-500">Why it fits</dt><dd className="mt-0.5">{a.why_us}</dd></div>
          {a.interests && a.interests.length > 0 && (
            <div>
              <dt className="text-xs font-medium text-zinc-500">Interests to choose in Meta</dt>
              <dd className="mt-1">
                <ul className="flex flex-wrap gap-1.5">
                  {a.interests.map((i) => <li key={i.id} className="rounded-full border border-zinc-200 px-2.5 py-0.5">{i.name} <span className="text-xs text-zinc-500">{sizeWords(i)}</span></li>)}
                </ul>
                <p className="help">Names from Meta&rsquo;s own list, with its guess of how many people that is worldwide.</p>
              </dd>
            </div>
          )}
        </div>
        <div className="space-y-3">
          {say.length > 0 && (
            <div>
              <dt className="text-xs font-medium text-zinc-500">What users of similar apps say about themselves</dt>
              <dd className="mt-0.5">
                <ul className="space-y-1">
                  {say.map((t) => <li key={t.n}>{t.what.charAt(0).toUpperCase() + t.what.slice(1)} <span className="text-xs text-zinc-500">{t.app}, {t.reviews} reviews</span></li>)}
                </ul>
              </dd>
            </div>
          )}
          <div>
          <dt className="flex flex-wrap items-center gap-2 text-xs font-medium text-zinc-500">What competitors&rsquo; ads suggest <span className={`rounded-full px-2 py-0.5 ${CONFIDENCE[a.signal]}`}>{a.basis === "gap" ? AUDIENCE_BASIS.gap : `${AUDIENCE_BASIS[a.basis]}, signals ${a.signal}`}</span></dt>
          <dd className="mt-0.5 space-y-1">
            {a.evidence && <p>{a.evidence}</p>}
            <ul className="space-y-1 text-xs text-zinc-600">
              {saw.map(({ message: m, facts }) => <li key={m.n}><span className="font-medium">{m.competitor}</span>: {facts}. <AdLinks m={m} /></li>)}
            </ul>
            {a.reached.length > 0 && <p className="text-xs text-zinc-600">Of the adults their ads reached, this many are {agesWords(a.age_min, a.age_max)}: {a.reached.map((r) => `${r.competitor} ${Math.round(r.share * 100)}%`).join(", ")}.</p>}
          </dd>
          </div>
        </div>
      </dl>
      {a.issues.length > 0 && <ul className="list-disc rounded-md bg-amber-50 p-3 pl-7 text-amber-900">{a.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
      <div className="flex flex-wrap items-start gap-3">
        {children}
        {added ? <p className="py-1.5 text-zinc-500">In your <Link href="/audiences" className="underline">audiences</Link>. Add its pain points there.</p> : <AddAudienceForm a={a} />}
      </div>
      {found}
    </li>
  );
}
