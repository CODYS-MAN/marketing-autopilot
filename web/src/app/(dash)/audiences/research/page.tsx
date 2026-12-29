import { type Audience, type ResearchApp, type ResearchSettings, type ResearchSuggestion, shortName } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { setAppStatus, setSuggestionStatus } from "./actions";
import { AddAppForm, StartButton, SuggestionForm } from "./forms";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function StatusButton({ action, id, status, children, className }: { action: (f: FormData) => Promise<void>; id: string; status: string; children: string; className?: string }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <SubmitButton className={className}>{children}</SubmitButton>
    </form>
  );
}

function Evidence({ s }: { s: ResearchSuggestion }) {
  const reviews = s.evidence.filter((e) => e.kind === "review");
  const ads = s.evidence.filter((e) => e.kind === "ad");
  return (
    <div className="space-y-2 text-sm">
      <p className="text-zinc-600">
        <span className="font-medium text-zinc-900">{count(s.mentions, "review")}</span> {s.mentions === 1 ? "says" : "say"} this.{s.fit && ` Your answer to it: ${s.fit}`}
      </p>
      <ul className="space-y-1.5 border-l-2 border-zinc-200 pl-3">
        {reviews.map((r, i) => (
          <li key={i}>
            &ldquo;{r.quote}&rdquo;{" "}
            <span className="whitespace-nowrap text-xs text-zinc-500">
              {r.app}, {r.country.toUpperCase()}, {count(r.rating, "star")}, {day(r.date)}
            </span>
          </li>
        ))}
      </ul>
      {ads.map((a, i) => (
        <p key={i} className="text-xs text-zinc-500">
          <Link href={`/ads/${a.competitor_id}`} className="underline">{a.competitor}</Link> advertises with this too: {a.point}
        </p>
      ))}
    </div>
  );
}

export default async function ResearchPage() {
  const { supabase, brand } = await requireBrand();
  const [settings, appRows, suggestionRows, audienceRows, competitorRows] = await Promise.all([
    supabase.from("research_settings").select("*").eq("brand_id", brand.id).maybeSingle<ResearchSettings>(),
    supabase.from("research_apps").select("*").eq("brand_id", brand.id).order("created_at").returns<ResearchApp[]>(),
    supabase.from("research_suggestions").select("*").eq("brand_id", brand.id).neq("status", "accepted").order("created_at", { ascending: false }).order("mentions", { ascending: false }).limit(200).returns<ResearchSuggestion[]>(),
    supabase.from("audiences").select("id, name").eq("brand_id", brand.id).order("created_at").returns<Pick<Audience, "id" | "name">[]>(),
    supabase.from("ads_competitors").select("id, name").eq("brand_id", brand.id).eq("status", "confirmed").order("created_at").returns<{ id: string; name: string }[]>(),
  ]);
  const error = settings.error ?? appRows.error ?? suggestionRows.error ?? audienceRows.error ?? competitorRows.error;
  // Shown by the error screen: an empty list would look as if there was nothing.
  if (error) throw new Error(error.message);
  const state = settings.data;
  const running = state?.running ?? false;
  const audiences = audienceRows.data ?? [];
  const waiting = (suggestionRows.data ?? []).filter((s) => s.status === "new");
  const rejected = (suggestionRows.data ?? []).filter((s) => s.status === "rejected");
  const apps = (appRows.data ?? []).filter((a) => a.status === "active");
  const removed = (appRows.data ?? []).filter((a) => a.status === "removed");
  const competitors = competitorRows.data ?? [];
  const linked = new Set((appRows.data ?? []).map((a) => a.competitor_id));
  const notFound = state?.last_run_at ? competitors.filter((c) => !linked.has(c.id)) : [];

  return (
    <div className="space-y-4">
      {running && <AutoRefresh ms={5000} />}
      <div>
        <Link href="/audiences" className="text-sm text-zinc-500 hover:underline">← Audiences</Link>
        <h1 className="mt-1 text-lg font-semibold">Pain points from reviews</h1>
        <p className="max-w-3xl text-sm text-zinc-500">
          Claude reads App Store reviews of your competitors and what their ads talk about, and suggests pain points your product helps with. Nothing is used until you add it to an audience.
        </p>
      </div>

      <section className="card space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <StartButton busy={running} again={!!state?.last_run_at} />
          {running ? (
            <Working className="text-sm text-zinc-600">This usually takes about a minute. You can leave this page.</Working>
          ) : (
            state?.last_run_at && (
              <p className="text-sm text-zinc-500">
                Last time, {day(state.last_run_at)}: {state.found ? count(state.found, "new pain point") : "nothing new"}. Claude read the {count(state.reviews_read, "most detailed review")} of the last 3 years, from {count(state.apps_read, "app")}.
              </p>
            )
          )}
        </div>
        {!running && state?.last_error && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{state.last_error}</p>}
        {competitors.length === 0 && apps.length === 0 && (
          <p className="text-sm text-zinc-500">
            There&rsquo;s nothing to read yet. Add your competitors on the <Link href="/ads" className="underline">Ads</Link> page, or an app below.
          </p>
        )}
      </section>

      {waiting.length > 0 && (
        <section className="card space-y-1">
          <h2 className="font-semibold">Suggestions <span className="font-normal text-zinc-400">{waiting.length}</span></h2>
          {audiences.length === 0 ? (
            <p className="text-sm text-amber-800">
              Pain points belong to an audience. <Link href="/audiences" className="underline">Add your first audience</Link>, then come back.
            </p>
          ) : (
            <p className="text-sm text-zinc-500">You can change the wording before you add one. It&rsquo;s active right away, so playbooks that take their topics from audiences start writing about it.</p>
          )}
          <ul className="divide-y divide-zinc-100">
            {waiting.map((s) => (
              <li key={s.id} className="space-y-3 py-4 last:pb-0">
                <SuggestionForm s={s} audiences={audiences} />
                <Evidence s={s} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card space-y-4">
        <h2 className="font-semibold">Apps <span className="font-normal text-zinc-400">{apps.length}</span></h2>
        {apps.length === 0 ? (
          <p className="text-sm text-zinc-500">Your competitors&rsquo; apps are looked up when you read reviews.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm">
            {apps.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div>
                  <a href={a.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{a.name}</a>
                  <span className="ml-2 text-xs text-zinc-500">
                    {[a.developer, a.matched_by === "name" && "found by name, so check that it’s the right one"].filter(Boolean).join(" · ")}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-zinc-500">
                  <span className={a.reviews_read === 0 ? "text-amber-800" : ""}>{a.reviews_read === null ? "Not read yet" : a.reviews_read ? `${count(a.reviews_read, "review")} found` : "No reviews found"}</span>
                  <StatusButton action={setAppStatus} id={a.id} status="removed" className="text-xs underline">Remove</StatusButton>
                </div>
              </li>
            ))}
          </ul>
        )}
        {notFound.length > 0 && <p className="text-sm text-zinc-500">Not found in the App Store: {notFound.map((c) => shortName(c.name)).join(", ")}. If one has an app, add its link.</p>}
        <AddAppForm />
      </section>

      {removed.length + rejected.length > 0 && (
        <details className="text-sm text-zinc-500">
          <summary className="cursor-pointer">Turned down and removed ({removed.length + rejected.length})</summary>
          <ul className="mt-2 space-y-1">
            {rejected.map((s) => (
              <li key={s.id} className="flex items-center gap-3">
                <span>{s.pain}</span>
                <StatusButton action={setSuggestionStatus} id={s.id} status="new" className="shrink-0 text-xs underline">Bring back</StatusButton>
              </li>
            ))}
            {removed.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <span>{a.name}</span>
                <StatusButton action={setAppStatus} id={a.id} status="active" className="shrink-0 text-xs underline">Bring back</StatusButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
