import { AD_FORMATS, type AdFormat, type AdMessage, type Confidence, messageFacts, type PlanAnalysis, sawFor } from "@ma/core";
import { country, day, num } from "../../format";
import { ChooseForm, HookForm } from "../forms";

export const CONFIDENCE: Record<Confidence, string> = { high: "bg-emerald-100 text-emerald-800", medium: "bg-amber-100 text-amber-800", low: "bg-zinc-100 text-zinc-600" };

export const Out = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className="underline">{children}</a>;

export function AdLinks({ m, label }: { m: AdMessage; label?: string }) {
  const urls = m.examples.filter((e) => e.url);
  return <>{urls.map((e, i) => <span key={e.id}>{i > 0 && ", "}<Out href={e.url}>{label ?? `ad ${i + 1}`}</Out></span>)}</>;
}

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="sm:grid sm:grid-cols-[8.5rem_1fr] sm:gap-3"><dt className="text-zinc-500">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>
);

export function AnalysisSection({ a, brand, title = "1. What competitors do", patterns = "The strongest patterns" }: { a: PlanAnalysis; brand: string; title?: string; patterns?: string }) {
  return (
    <section className="card space-y-6">
      <h3 className="font-semibold">{title}</h3>
      <div className="space-y-4">
        <h4 className="text-sm font-medium">{patterns}</h4>
        {a.patterns.length === 0 && <p className="text-sm text-zinc-500">No pattern is strong enough to name. More competitors with more ads would help.</p>}
        <ol className="space-y-4">
          {a.patterns.map((p, i) => (
            <li key={i} className="rounded-md border border-zinc-200 p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 flex-1 font-medium">{i + 1}. {p.pattern}</p>
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${CONFIDENCE[p.confidence]}`}>Confidence: {p.confidence}</span>
              </div>
              <div className="mt-2 grid gap-3 md:grid-cols-2">
                <div>
                  <p className="text-xs font-medium text-zinc-500">What we saw</p>
                  <ul className="mt-1 space-y-1">
                    {sawFor(p.messages, a.messages).map(({ message: m, facts }) => (
                      <li key={m.n}><span className="font-medium">{m.competitor}</span>: {facts}. <AdLinks m={m} /></li>
                    ))}
                    {p.sources.map((n) => a.sources[n - 1]).filter((s) => !!s).map((s) => <li key={s.n}><Out href={s.url}>{s.title}</Out></li>)}
                  </ul>
                </div>
                <div>
                  <p className="text-xs font-medium text-zinc-500">What we conclude</p>
                  <p className="mt-1">{p.concluded}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="grid gap-6 text-sm md:grid-cols-2">
        <div>
          <h4 className="font-medium">What everyone does</h4>
          {a.copied.length ? <ul className="mt-1 list-disc space-y-1 pl-5">{a.copied.map((c) => <li key={c.point}>{c.point}</li>)}</ul> : <p className="mt-1 text-zinc-500">Nothing that several competitors share.</p>}
        </div>
        <div>
          <h4 className="font-medium">Gaps {brand} could own</h4>
          {a.gaps.length ? <ul className="mt-1 list-disc space-y-1 pl-5">{a.gaps.map((g) => <li key={g.gap}><span className="font-medium">{g.gap}</span> {g.why}</li>)}</ul> : <p className="mt-1 text-zinc-500">None found.</p>}
        </div>
      </div>

      {a.videos.length > 0 && (
        <div className="text-sm">
          <h4 className="font-medium">Their videos outside ads</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {a.videos.map((v) => {
              const s = a.sources[v.source - 1];
              return <li key={v.source}>{v.what}{v.views && ` (${v.views} views, as the page says)`} {s && <Out href={s.url}>Open ↗</Out>}</li>;
            })}
          </ul>
        </div>
      )}

      {a.silent.length > 0 && <p className="text-sm text-zinc-600">No ads found for {a.silent.join(", ")}.</p>}

      <div className="rounded-md bg-zinc-50 p-3 text-sm">
        <h4 className="font-medium">What we couldn&rsquo;t check</h4>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-zinc-600">{a.unchecked.map((u) => <li key={u}>{u}</li>)}</ul>
      </div>

      {a.messages.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">All {num(a.messages.length)} messages we read</summary>
          <p className="help">Ads with the same words count as one message. The strongest signals come first.</p>
          <ul className="mt-3 divide-y divide-zinc-100">
            {a.messages.map((m) => (
              <li key={m.n} className="space-y-2 py-4 first:pt-0">
                <p className="break-words"><span className="font-medium">{m.competitor}</span>: &ldquo;{m.text.length > 280 ? `${m.text.slice(0, 280).trim()}…` : m.text}&rdquo;</p>
                <dl className="space-y-1 text-xs">
                  <Row label="Signals">{messageFacts(m)}</Row>
                  <Row label="Format">{Object.keys(m.formats).map((f) => AD_FORMATS[f as AdFormat] ?? f).join(", ") || "Not known"}</Row>
                  <Row label="First 3 seconds">{m.hook || <span className="text-zinc-400">Not filled in</span>}</Row>
                  {m.angle && <Row label="Angle">{m.angle}</Row>}
                  <Row label="Offer">{m.offer || "None"}</Row>
                  <Row label="Button">{m.cta || <span className="text-zinc-400">Meta doesn&rsquo;t say</span>}</Row>
                  <Row label="Landing page">{m.landing_url ? <Out href={m.landing_url}>{m.landing_url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)}</Out> : <span className="text-zinc-400">Meta doesn&rsquo;t say</span>}</Row>
                  <Row label="First started">{m.first_started ? day(m.first_started) : "Not known"}</Row>
                  {m.countries.length > 0 && <Row label="Countries">{m.countries.slice(0, 6).map(country).join(", ")}{m.countries.length > 6 && ` +${m.countries.length - 6}`}</Row>}
                  <Row label="Ads"><AdLinks m={m} /></Row>
                </dl>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function WatchSection(o: { videos: { id: string; url: string; competitor: string; text: string; hook: string }[]; market: string; pages: { name: string; url: string }[]; searches: { name: string; url: string }[]; videosOf: { name: string; url: string }[]; tiktok: string }) {
  const libraries = [...o.pages, ...o.searches];
  return (
    <section className="card space-y-4 text-sm">
      <div>
        <h3 className="font-semibold">Look for yourself</h3>
        <p className="max-w-3xl text-zinc-600">Meta doesn&rsquo;t hand over the videos themselves. Watch a few and write down what happens in the first 3 seconds. The next analysis uses it, which makes the ideas noticeably sharper.</p>
      </div>
      {o.videos.length > 0 && (
        <ul className="space-y-4">
          {o.videos.map((v) => (
            <li key={v.id} className="space-y-1">
              <p className="break-words"><span className="font-medium">{v.competitor}</span>: &ldquo;{v.text.length > 120 ? `${v.text.slice(0, 120).trim()}…` : v.text}&rdquo; <Out href={v.url}>Watch ↗</Out></p>
              <HookForm ad={v.id} hook={v.hook} />
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-1">
        {libraries.length > 0 && <p>Their running ads in {o.market}: {libraries.map((l, i) => <span key={l.url}>{i > 0 && ", "}<Out href={l.url}>{l.name}</Out></span>)}</p>}
        {o.videosOf.length > 0 && <p>Their videos on TikTok: {o.videosOf.map((l, i) => <span key={l.url}>{i > 0 && ", "}<Out href={l.url}>{l.name}</Out></span>)}</p>}
        <p>Top ads on TikTok in {o.market}: <Out href={o.tiktok}>TikTok Creative Center ↗</Out></p>
        <p className="help">Add ads worth keeping by hand on the competitor&rsquo;s page. The next analysis reads them too.</p>
      </div>
    </section>
  );
}

export function CampaignSection({ a, plan, busy, locked, written }: { a: PlanAnalysis; plan: { id: string; chosen: number | null; budget: number; currency: string }; busy: boolean; locked: boolean; written: boolean }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="font-semibold">2. Campaign ideas</h3>
        <p className="max-w-3xl text-sm text-zinc-600">{plan.chosen ? "" : "Choose one to get its scripts. "}We would run number {a.first} first: {a.first_reason}</p>
      </div>
      <ol className="grid gap-4 lg:grid-cols-3">
        {a.campaigns.map((c, i) => {
          const n = i + 1;
          const chosen = plan.chosen === n;
          return (
            <li key={n} className={`card flex flex-col gap-3 text-sm ${chosen ? "ring-2 ring-indigo-500" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h4 className="min-w-0 flex-1 font-semibold">{n}. {c.name}</h4>
                {chosen ? <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-800">Chosen</span> : a.first === n && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">Run first</span>}
              </div>
              <p className="font-medium">&ldquo;{c.main_message}&rdquo;</p>
              <dl className="space-y-2">
                {([["Audience", c.audience], ["Angle", c.angle], ["Formats", c.formats.join(", ")], ["Why it suits you", c.why_us]] as const).map(([k, v]) => <div key={k}><dt className="text-xs text-zinc-500">{k}</dt><dd>{v}</dd></div>)}
                <div>
                  <dt className="text-xs text-zinc-500">Evidence</dt>
                  <dd>
                    {c.evidence}
                    <ul className="mt-1 space-y-1 text-xs text-zinc-600">
                      {sawFor(c.messages, a.messages).map(({ message: m, facts }) => <li key={m.n}>{m.competitor}: {facts}. <AdLinks m={m} /></li>)}
                      {c.sources.map((x) => a.sources[x - 1]).filter((s) => !!s).map((s) => <li key={s.n}><Out href={s.url}>{s.title}</Out></li>)}
                    </ul>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-zinc-500">Budget: {num(plan.budget)} {plan.currency} in all</dt>
                  <dd><ul className="space-y-1">{c.ad_sets.map((s) => <li key={s.name}><span className="font-medium">{s.share}% {s.name}</span>: {s.idea}</li>)}</ul></dd>
                </div>
                <div><dt className="text-xs text-zinc-500">Stop if</dt><dd>{c.stop_if}</dd></div>
                <div><dt className="text-xs text-zinc-500">Spend more if</dt><dd>{c.scale_if}</dd></div>
              </dl>
              {!locked && (
                <div className="mt-auto pt-1">
                  <ChooseForm id={plan.id} campaign={n} label={chosen ? (written ? "Write new scripts" : "Write the scripts") : "Choose this one"} primary={!plan.chosen && a.first === n} busy={busy} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="help">The limits for stopping and spending more are starting points for this budget, not figures from the industry.</p>
    </section>
  );
}
