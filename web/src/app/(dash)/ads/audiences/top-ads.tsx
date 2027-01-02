import { agesWords, type AudienceIdea, type JobPayloads, type JobProgress, libraryLinks, messageFacts, messageSignals, type TopAd, type TopAdsRow, type TopKind } from "@ma/core";
import { Working } from "@/components/spinner";
import { country, day, num } from "../format";
import { VersionsForm } from "./forms";

type Countries = { code: string; name: string }[];
/** A search in the queue, or at work. */
export type SearchJob = { payload: JobPayloads["ads_find_top_ads"]; progress: JobProgress | null };

/** What the two searches found for one audience. Belongs into its card. */
export function TopAdsResults({ a, rows, jobs, market, countries }: { a: AudienceIdea; rows: TopAdsRow[]; jobs: SearchJob[]; market: string | null; countries: Countries }) {
  const shown = (["any", "ai"] as const).flatMap((kind) => rows.find((r) => r.audience === a.n && r.kind === kind && (r.running || r.last_error || r.result?.audience === a.name)) ?? []);
  return shown.map((r) => <Found key={r.kind} a={a} r={r} progress={jobs.find((j) => j.payload.audience === a.n && j.payload.kind === r.kind)?.progress ?? null} market={market} countries={countries} />);
}

function Found({ a, r, progress, market, countries }: { a: AudienceIdea; r: TopAdsRow; progress: JobProgress | null; market: string | null; countries: Countries }) {
  const result = r.result?.audience === a.name ? r.result : null;
  const ages = agesWords(a.age_min, a.age_max);
  return (
    <section className="space-y-3 border-t border-zinc-100 pt-4">
      <h4 className="font-semibold">{r.kind === "any" ? "Top ads for these people" : "Rivals\u2019 top ads made with AI"}</h4>
      {r.running ? <Working className="text-zinc-600">{r.kind === "ai" ? <>Finding your rivals&rsquo; ads and looking at their videos. {progress?.of ? `${num(progress.done ?? 0)} of ${num(progress.of)} videos done.` : "This takes 5 to 15 minutes."} You can leave this page.</> : <>Searching Meta&rsquo;s ad library. This takes about a minute, and you can leave this page.</>}</Working>
        : r.last_error && <p className="rounded-md bg-red-50 p-3 text-red-800">That didn&rsquo;t work: {r.last_error}</p>}
      {result && !r.running && (
        <>
          {result.ads.length === 0 && <p className="text-zinc-600">No ad fits this time. {result.note}</p>}
          <ol className="space-y-3">{result.ads.map((ad) => <Ad key={ad.watch} ad={ad} audience={a.n} kind={r.kind} ages={ages} market={market} countries={countries} />)}</ol>
          {result.ads.length > 0 && result.note && <p className="text-zinc-600">{result.note}</p>}
          <div className="help space-y-1">
            <p>
              {r.kind === "ai"
                ? "Ads made fully with AI come first, in the order of how many people of these ages they reached. Meta publishes no clicks or installs, and a large budget helps with reach. It doesn\u2019t say how an ad was made either: the app looked at six pictures of each video, so watch an ad before you rely on it."
                : "Meta publishes no ratings and no results. The order comes from how many people of these ages an ad reached, how long it has run and how many versions it has. A large budget helps with all of that, and somebody who saw several versions counts several times."}
            </p>
            <p>
              {num(result.looked.ads)} ads of {num(result.looked.advertisers)} advertisers searched{result.looked.videos !== undefined && `, ${num(result.looked.videos)} videos looked at`}{r.written_at && `, ${day(r.written_at)}`}, all shown in the EU, the UK or Brazil. Searched for: {result.words.join(", ")}.{" "}
              {(result.looked.videos_left ?? 0) > 0 && <>{num(result.looked.videos_left!)} more {result.looked.videos_left === 1 ? "video hasn\u2019t" : "videos haven\u2019t"} been looked at yet: click <span className="font-medium">Find top rated AI ad</span> again to go on with them.{" "}</>}
              <a href={libraryLinks(market ?? "US", []).tiktok} target="_blank" rel="noreferrer" className="underline">TikTok&rsquo;s own top ads{market && ` in ${country(market)}`} ↗</a> need a TikTok login.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function Ad({ ad, audience, kind, ages, market, countries }: { ad: TopAd; audience: number; kind: TopKind; ages: string; market: string | null; countries: Countries }) {
  const signals = messageSignals(ad.message);
  return (
    <li className="space-y-2 rounded-md border border-zinc-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h5 className="font-medium">{ad.n}. {ad.message.competitor}</h5>
        {ad.site && <span className="text-xs text-zinc-500">{ad.site}</span>}
        {ad.look && <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ad.look.made === "ai" ? "bg-violet-100 text-violet-800" : "bg-zinc-100 text-zinc-600"}`}>{ad.look.made === "ai" ? "Looks made with AI" : "Looks partly made with AI"}</span>}
        <a href={ad.watch} target="_blank" rel="noreferrer" className="ml-auto underline">Watch the ad ↗</a>
      </div>
      <p className="text-xs text-zinc-600">{ad.in_ages !== null && <><span className="font-medium text-zinc-900">{num(ad.in_ages)} people aged {ages} reached</span> · </>}{messageFacts(ad.message)}{signals.length > 0 && <>. Good sign: {signals.join(", ")}</>}</p>
      {ad.look && <p className="max-w-3xl"><span className="font-medium">{ad.look.style}.</span> {ad.look.video}</p>}
      {ad.message.text && <p className="line-clamp-3 max-w-3xl text-zinc-600">&ldquo;{ad.message.text}&rdquo;</p>}
      {ad.english && <p className="max-w-3xl text-zinc-600"><span className="font-medium text-zinc-900">In English:</span> {ad.english}</p>}
      {ad.look?.signs && <p className="text-xs text-zinc-600">What points to AI: {ad.look.signs}</p>}
      <dl className="grid gap-3 md:grid-cols-3">
        {([["Why it may work", ad.why], ["What to take over", ad.keep], ["What has to be yours", ad.change]] as const).filter(([, text]) => text).map(([label, text]) => (
          <div key={label}><dt className="text-xs font-medium text-zinc-500">{label}</dt><dd className="mt-0.5">{text}</dd></div>
        ))}
      </dl>
      <details>
        <summary className="cursor-pointer font-medium">Make our version</summary>
        <VersionsForm audience={audience} kind={kind} ad={ad} market={market} countries={countries} />
      </details>
    </li>
  );
}
