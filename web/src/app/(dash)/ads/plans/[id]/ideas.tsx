import { type AdIdea, type AdPlan, IDEA_BASIS, IDEA_KINDS, MAX_IDEAS, type PlanAnalysis, sawFor } from "@ma/core";
import { CopyButton } from "@/components/copy-button";
import { PICK_FORM, PickForm, WriteIdeasForm } from "../forms";
import { AdLinks, CONFIDENCE } from "./analysis";
import { AiLabel, HowTo, Issues, ScriptTable } from "./scripts";

const KIND = { ai: "bg-violet-100 text-violet-800", ugc: "bg-sky-100 text-sky-800" } as const;
const Badge = ({ className, children }: { className: string; children: React.ReactNode }) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${className}`}>{children}</span>;

function CopyText({ i }: { i: AdIdea }) {
  const parts = [["Text above the ad", i.copy.primary_text], ["Headline", i.copy.headline], ["Description", i.copy.description]].filter(([, text]) => text) as [string, string][];
  return (
    <div>
      <h5 className="font-medium">Text next to the ad</h5>
      <dl className="mt-1 divide-y divide-zinc-100">
        {parts.map(([label, text]) => (
          <div key={label} className="gap-3 py-2 sm:grid sm:grid-cols-[9rem_1fr_auto]">
            <dt className="text-zinc-500">{label}</dt>
            <dd className="min-w-0 whitespace-pre-line break-words">{text}</dd>
            <CopyButton text={text} className="text-xs underline" />
          </div>
        ))}
      </dl>
    </div>
  );
}

function Idea({ i, a, plan, busy, locked, full }: { i: AdIdea; a: PlanAnalysis; plan: AdPlan; busy: boolean; locked: boolean; full: boolean }) {
  const saw = sawFor(i.messages, a.messages);
  const picked = plan.picked?.includes(i.n) ?? false;
  const box = `pick-${i.n}`;
  return (
    <li className={`card space-y-3 text-sm ${locked && !picked ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-3">
        <input id={box} type="checkbox" name="pick" value={i.n} form={PICK_FORM} defaultChecked={picked} disabled={locked} className="mt-1 size-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={box} className="text-base font-semibold">{i.n}. {i.title}</label>
            <Badge className={KIND[i.kind]}>{IDEA_KINDS[i.kind]}</Badge>
            {i.ai_disclosure && <AiLabel />}
          </div>
          <p className="max-w-3xl">{i.idea}</p>
          {i.like && <p className="text-xs text-zinc-500">A variation of ad {i.like}</p>}
        </div>
      </div>
      <dl className="grid gap-3 md:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-zinc-500">Why it fits</dt>
          <dd className="mt-0.5">{i.why_us}</dd>
        </div>
        <div>
          <dt className="flex flex-wrap items-center gap-2 text-xs font-medium text-zinc-500">What competitors&rsquo; ads suggest <Badge className={CONFIDENCE[i.signal]}>{i.basis === "gap" ? IDEA_BASIS.gap : `${IDEA_BASIS[i.basis]}, signals ${i.signal}`}</Badge></dt>
          <dd className="mt-0.5 space-y-1">
            {i.evidence && <p>{i.evidence}</p>}
            <ul className="text-xs text-zinc-600">
              {saw.map(({ message: m, facts }) => <li key={m.n}><span className="font-medium">{m.competitor}</span>: {facts}. <AdLinks m={m} /></li>)}
            </ul>
          </dd>
        </div>
      </dl>
      <Issues issues={i.issues} />
      <details>
        <summary className="cursor-pointer font-medium">Script, {i.seconds} seconds{i.kind === "ai" ? ", with prompts" : ", with a filming brief"}</summary>
        <div className="mt-3 space-y-4">
          <ScriptTable rows={i.scenes.map((s) => ({ ...s, time: `${s.from}–${s.to} s` }))} />
          <HowTo brief={i.brief} prompts={i.prompts} />
          <CopyText i={i} />
        </div>
      </details>
      {!locked && !full && <WriteIdeasForm id={plan.id} like={i.n} label="More like this" busy={busy} />}
    </li>
  );
}

export function IdeasSection({ plan, a, ideas, busy, locked }: { plan: AdPlan; a: PlanAnalysis; ideas: AdIdea[]; busy: boolean; locked: boolean }) {
  return (
    <section className="space-y-4">
      <div>
        <h3 className="font-semibold">1. Pick the ads you like</h3>
        <p className="max-w-3xl text-sm text-zinc-600">The best fit comes first. That&rsquo;s a judgement, not proof: nobody outside knows what competitors&rsquo; ads bring in.{ideas.length >= MAX_IDEAS && " This list is full, so start a new one for more."}</p>
      </div>
      <ol className="space-y-4">
        {ideas.map((i) => <Idea key={i.n} i={i} a={a} plan={plan} busy={busy} locked={locked} full={ideas.length >= MAX_IDEAS} />)}
      </ol>
    </section>
  );
}

export function PickSection({ plan }: { plan: AdPlan }) {
  return (
    <section className="card space-y-4">
      <div>
        <h3 className="font-semibold">2. Put them into one campaign</h3>
        <p className="max-w-3xl text-sm text-zinc-600">The ads you ticked share one ad set and the whole budget, so Meta can find out which one works. Next you see the full setup, and only your approval creates the paused draft.</p>
      </div>
      <PickForm plan={plan} />
    </section>
  );
}
