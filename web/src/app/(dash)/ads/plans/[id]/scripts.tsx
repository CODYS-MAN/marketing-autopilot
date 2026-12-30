import { CONCEPT_KINDS, HOOK_SECONDS, type PlanConcept, type PlanScripts } from "@ma/core";
import { CopyButton } from "@/components/copy-button";

export const AiLabel = () => <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">Needs an AI label</span>;

const Label = ({ children }: { children: string }) => <span className="text-zinc-500 sm:hidden">{children}</span>;

export type ScriptRow = { time: string; note?: string; visual: string; voiceover: string; on_screen: string };

/** On a phone, where a creator reads it while filming, every scene is a block instead of a row. */
export function ScriptTable({ rows }: { rows: ScriptRow[] }) {
  return (
    <table className="block w-full text-left sm:table">
      <thead className="hidden text-xs text-zinc-500 sm:table-header-group">
        <tr><th className="w-24 py-2 pr-4 font-medium">Time</th><th className="w-[36%] py-2 pr-4 font-medium">Visual</th><th className="py-2 pr-4 font-medium">Voiceover</th><th className="py-2 font-medium">Text on screen</th></tr>
      </thead>
      <tbody className="block divide-y divide-zinc-100 sm:table-row-group">
        {rows.map((r, i) => (
          <tr key={i} className={`block space-y-1 px-2 py-3 align-top sm:table-row ${r.note ? "bg-zinc-50" : ""}`}>
            <td className="block whitespace-nowrap font-medium tabular-nums sm:table-cell sm:py-2 sm:pl-1 sm:pr-4 sm:font-normal">{r.time}{r.note && <span className="ml-2 text-xs font-normal text-zinc-500 sm:ml-0 sm:block">{r.note}</span>}</td>
            <td className="block sm:table-cell sm:py-2 sm:pr-4">{r.visual}</td>
            <td className="block sm:table-cell sm:py-2 sm:pr-4"><Label>Voiceover: </Label>{r.voiceover || <span className="text-zinc-400">None</span>}</td>
            <td className="block sm:table-cell sm:py-2 sm:font-medium"><Label>On screen: </Label>{r.on_screen}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The brief for a creator, or the prompts for a video tool, whichever the video has. */
export function HowTo({ brief, prompts }: Pick<PlanConcept, "brief" | "prompts">) {
  return (
    <>
      {brief && (
        <div className="rounded-md bg-zinc-50 p-3">
          <h5 className="font-medium">Filming brief for the creator</h5>
          <dl className="mt-1 space-y-1">
            <div><dt className="inline text-zinc-500">Who: </dt><dd className="inline">{brief.who}</dd></div>
            <div><dt className="inline text-zinc-500">Where: </dt><dd className="inline">{brief.setting}</dd></div>
            <div><dt className="text-zinc-500">Shots:</dt><dd><ul className="list-disc pl-5">{brief.shots.map((s) => <li key={s}>{s}</li>)}</ul></dd></div>
            <div><dt className="inline text-zinc-500">In their own words: </dt><dd className="inline">{brief.say_freely}</dd></div>
            {brief.avoid.length > 0 && <div><dt className="text-zinc-500">Avoid:</dt><dd><ul className="list-disc pl-5">{brief.avoid.map((s) => <li key={s}>{s}</li>)}</ul></dd></div>}
          </dl>
        </div>
      )}
      {prompts.length > 0 && (
        <div className="space-y-2">
          <h5 className="font-medium">Prompts for the video tool</h5>
          <ul className="space-y-2">
            {prompts.map((p, i) => (
              <li key={i} className="rounded-md bg-zinc-50 p-3">
                <div className="flex items-start justify-between gap-3"><p className="text-xs text-zinc-500">{p.shot}</p><CopyButton text={p.prompt} className="text-xs underline" /></div>
                <p className="mt-1 break-words">{p.prompt}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function Issues({ issues }: { issues: string[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-medium">Check these points before filming</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">{issues.map((x) => <li key={x}>{x}</li>)}</ul>
    </div>
  );
}

function Concept({ c }: { c: PlanConcept }) {
  return (
    <article className="card space-y-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-zinc-500">{CONCEPT_KINDS[c.kind]} · {c.seconds} seconds</p>
          <h4 className="font-semibold">{c.title}</h4>
        </div>
        {c.ai_disclosure && <AiLabel />}
      </div>
      <p className="max-w-3xl">{c.idea}</p>
      <ScriptTable rows={[
        ...c.hooks.map((h, i) => ({ time: `0–${HOOK_SECONDS} s`, note: `Opening ${"ABC"[i]}`, ...h })),
        ...c.scenes.map((s) => ({ ...s, time: `${s.from}–${s.to} s` })),
      ]} />
      <p className="help">Film all three openings: the rest stays the same, so you can test which one stops people.</p>
      <HowTo brief={c.brief} prompts={c.prompts} />
    </article>
  );
}

export function ScriptsSection({ s }: { s: PlanScripts }) {
  return (
    <section className="space-y-4">
      <div>
        <h3 className="font-semibold">3. Scripts for &ldquo;{s.campaign_name}&rdquo;</h3>
        <p className="max-w-3xl text-sm text-zinc-600">Each one works with the sound off.</p>
      </div>
      <Issues issues={s.issues} />
      {s.concepts.map((c) => <Concept key={c.kind} c={c} />)}
      <article className="card space-y-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><p className="text-xs text-zinc-500">Carousel · {s.carousel.slides.length} slides</p><h4 className="font-semibold">{s.carousel.title}</h4></div>
          {s.carousel.ai_disclosure && <AiLabel />}
        </div>
        <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {s.carousel.slides.map((x, i) => (
            <li key={i} className="rounded-md bg-zinc-50 p-3"><p className="text-xs text-zinc-500">Slide {i + 1}</p><p className="mt-1 font-medium">{x.text}</p><p className="mt-1 text-zinc-600">{x.visual}</p></li>
          ))}
        </ol>
      </article>
    </section>
  );
}
