"use client";
import { type LookSource, MOOD_LABELS, type Playbook, REEL_MOODS } from "@ma/core";
import Link from "next/link";
import { createContext, type ReactNode, useActionState, useContext, useState } from "react";
import { FilePicker } from "@/components/file-picker";
import { keepValues } from "@/components/keep-values";
import { Spinner } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import type { AudienceWithPoints } from "@/lib/playbooks";
import { createClient } from "@/lib/supabase/browser";
import { type ActionResult, approveTemplate, deletePlaybook, generateNow, requestTemplateBuild, saveLook, savePlaybook, setReferences } from "../actions";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const REF_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_REF_BYTES = 5 * 1024 * 1024;

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <p className="text-sm text-red-600">{r.error}</p>;
  if (r.ok) return <p className="text-sm text-emerald-700">{r.ok}</p>;
  return null;
}

type Acc = { id: string; handle: string; locale: string; status: string };

/** The value of a choice whose audience or pain point was deleted; saving it is refused. */
const DELETED = "deleted";

function countLabel(n: number) {
  return `${n} active pain point${n === 1 ? "" : "s"}`;
}

/** Which audience, and which of its pain points, the playbook writes for. */
function TopicPicker({ playbook: p, audiences }: { playbook: Playbook; audiences: AudienceWithPoints[] }) {
  const savedAudience = p.topic_scope === "all" ? "" : (p.audience_id ?? DELETED);
  const savedPoint = p.topic_scope === "pain_point" ? (p.pain_point_id ?? DELETED) : "";
  const [audienceId, setAudienceId] = useState(savedAudience);
  const [pointId, setPointId] = useState(savedPoint);
  const audience = audiences.find((a) => a.id === audienceId);
  const point = audience?.pain_points.find((x) => x.id === pointId);
  const activeOf = (a: AudienceWithPoints) => (a.active ? a.pain_points.filter((x) => x.active).length : 0);
  const total = audiences.reduce((n, a) => n + activeOf(a), 0);
  const changed = p.topic_source !== "audiences" || audienceId !== savedAudience || pointId !== savedPoint;

  const problem =
    audienceId === DELETED
      ? "The audience you chose was deleted. Nothing is written until you pick another one."
      : pointId === DELETED
        ? "The pain point you chose was deleted. Nothing is written until you pick another one."
        : audience && !audience.active
          ? "This audience is paused, so nothing is written for it. Activate it on the Audiences page."
          : point && !point.active
            ? "This pain point is paused, so nothing is written for it. Activate it on the Audiences page."
            : (audience ? activeOf(audience) : total) === 0
              ? "No active pain points here yet. Add some on the Audiences page."
              : null;

  return (
    <div className="ml-6 space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <label className="label" htmlFor="audience_id">
            Audience
          </label>
          <select
            id="audience_id"
            className="input"
            name="audience_id"
            value={audienceId}
            onChange={(e) => {
              setAudienceId(e.target.value);
              setPointId("");
            }}
          >
            {savedAudience === DELETED && <option value={DELETED}>Deleted: pick another one</option>}
            <option value="">All audiences ({countLabel(total)})</option>
            {audiences.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.active ? countLabel(activeOf(a)) : "paused"})
              </option>
            ))}
          </select>
        </div>
        {audience && (
          <div className="min-w-0">
            <label className="label" htmlFor="pain_point_id">
              Pain point
            </label>
            <select id="pain_point_id" className="input" name="pain_point_id" value={pointId} onChange={(e) => setPointId(e.target.value)}>
              {savedPoint === DELETED && audienceId === savedAudience && <option value={DELETED}>Deleted: pick another one</option>}
              <option value="">All active pain points ({activeOf(audience)})</option>
              {audience.pain_points.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.description}
                  {x.active ? "" : " (paused)"}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {problem && <p className="text-sm text-amber-800">{problem}</p>}
      {changed && !problem && <p className="help">Press Save before you generate candidates, so they use this choice.</p>}
    </div>
  );
}

export function SettingsForm({ playbook: p, accounts, audiences }: { playbook: Playbook; accounts: Acc[]; audiences: AudienceWithPoints[] }) {
  const [r, action] = useActionState<ActionResult, FormData>(savePlaybook, {});
  const [topics, setTopics] = useState(p.topic_source);
  const selected = new Set(p.target_account_ids);
  return (
    <form action={action} ref={keepValues} className="space-y-4">
      <input type="hidden" name="id" value={p.id} />
      <div>
        <label className="label">Name</label>
        <input className="input" name="name" defaultValue={p.name} required />
      </div>
      <div>
        <label className="label">Topics</label>
        <div className="space-y-1 text-sm">
          <label className="flex items-start gap-2">
            <input type="radio" name="topic_source" value="brief" checked={topics === "brief"} onChange={() => setTopics("brief")} className="mt-1" />
            <span>From the brief below: one set of candidates per run.</span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name="topic_source"
              value="audiences"
              checked={topics === "audiences"}
              onChange={() => setTopics("audiences")}
              className="mt-1"
            />
            <span>
              From <Link href="/audiences" className="underline">Audiences</Link>: one set of candidates per run for each pain point
              you choose here. The brief below still sets the tone and format.
            </span>
          </label>
          {topics === "audiences" && <TopicPicker playbook={p} audiences={audiences} />}
        </div>
      </div>
      <div>
        <label className="label">Brief (system prompt)</label>
        <textarea
          className="input min-h-56 font-mono text-sm"
          name="prompt"
          defaultValue={p.prompt}
          placeholder={
            "Who it's for, what the carousels are about, the tone, and what a great one looks like.\n\n" +
            "e.g. Students preparing for exams who lose hours to their phone. Each carousel teaches one study technique " +
            "(spaced repetition, active recall, Pomodoro…) in 5–7 slides and shows how Flashblock helps. Direct, upbeat, no hype."
          }
        />
        <p className="help">Your brand kit (product facts, voice, banned claims, glossary) is added automatically.</p>
      </div>
      <div>
        <label className="label">Post to</label>
        <div className="flex flex-wrap gap-3 text-sm">
          {accounts.length === 0 && <span className="text-zinc-500">Connect an account first.</span>}
          {accounts.map((a) => (
            <label key={a.id} className="flex items-center gap-1">
              <input type="checkbox" name="accounts" value={a.id} defaultChecked={selected.has(a.id)} />@{a.handle}{" "}
              <span className="text-zinc-400">{a.locale}</span>
            </label>
          ))}
        </div>
      </div>
      <div>
        <label className="label">Formats</label>
        <div className="space-y-1 text-sm">
          <label className="flex items-start gap-2 text-zinc-500">
            <input type="checkbox" checked disabled className="mt-1" />
            <span>Carousel</span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="make_reels" defaultChecked={p.make_reels} className="mt-1" />
            <span>
              Also a Reel from every carousel: a vertical video that pages through the same slides. Instagram accounts only.
            </span>
          </label>
          <label className="flex flex-wrap items-center gap-2 pl-6">
            Music on Reels
            <select className="input !w-auto" name="reel_mood" defaultValue={p.reel_mood}>
              {REEL_MOODS.map((m) => (
                <option key={m} value={m}>
                  {m === "any" ? "Any track" : m === "none" ? "No music" : m === "composed" ? "Composed by Claude" : MOOD_LABELS[m]}
                </option>
              ))}
            </select>
            <span className="text-zinc-500">
              Tracks come from your <Link href="/brand?tab=music" className="underline">brand kit</Link>. Claude can also compose music to fit each Reel&rsquo;s slides.
            </span>
          </label>
        </div>
        <p className="help">
          Each Reel is an extra post with its own time, so check that your <Link href="/accounts" className="underline">accounts</Link> have
          enough posting times.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label">{topics === "audiences" ? "Candidates per pain point" : "Candidates per run"}</label>
          <select className="input" name="candidates_per_run" defaultValue={p.candidates_per_run}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Run at</label>
          <input className="input" name="run_time" defaultValue={p.run_time} placeholder="07:00" />
        </div>
        <div>
          <label className="label">Timezone</label>
          <input className="input" name="timezone" list="timezones" defaultValue={p.timezone} />
        </div>
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {DAYS.map((d, i) => (
          <label key={d} className="flex items-center gap-1">
            <input type="checkbox" name="run_days" value={i} defaultChecked={p.run_days.includes(i)} /> {d}
          </label>
        ))}
      </div>
      <p className="help">
        {p.active
          ? "Runs on this schedule. To stop it, use “Pause playbook” at the top of the page."
          : "Paused: nothing runs on this schedule until you start it at the top of the page."}
      </p>
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Saving…">
          Save
        </SubmitButton>
        <Msg r={r} />
      </div>
    </form>
  );
}

export function DeletePlaybookButton({ id, name }: { id: string; name: string }) {
  return (
    <form action={deletePlaybook}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton
        className="btn-danger"
        pendingText="Deleting…"
        onClick={(e) => {
          if (!confirm(`Delete “${name}” for good? Its settings, template and reference slides are removed. Posts it already made stay. To only stop new content, pause it instead.`)) e.preventDefault();
        }}
      >
        Delete playbook
      </SubmitButton>
    </form>
  );
}

function safeName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(-60);
}

/** Step 1: copy a carousel, or let Claude design from the brand kit. `children` shows the uploaded slides. */
type LookDraft = { look: LookSource; setLook: (l: LookSource) => void; designPrompt: string; setDesignPrompt: (s: string) => void };
const LookContext = createContext<LookDraft | null>(null);

/** What step 1 shows right now, saved or not, so that step 3 builds exactly that. */
export function LookProvider({ playbook: p, children }: { playbook: Playbook; children: ReactNode }) {
  const [look, setLook] = useState(p.look_source);
  const [designPrompt, setDesignPrompt] = useState(p.design_prompt);
  return <LookContext value={{ look, setLook, designPrompt, setDesignPrompt }}>{children}</LookContext>;
}

function useLook(): LookDraft {
  const draft = useContext(LookContext);
  if (!draft) throw new Error("useLook needs a LookProvider");
  return draft;
}

export function LookSection({ playbook: p, userId, kit, children }: { playbook: Playbook; userId: string; kit: string | null; children: ReactNode }) {
  const [r, action] = useActionState<ActionResult, FormData>(saveLook, {});
  const { look, setLook, designPrompt, setDesignPrompt } = useLook();
  const count = p.reference_media.length;
  return (
    <div className="space-y-4">
      <div className="space-y-1 text-sm">
        <label className="flex items-start gap-2">
          <input type="radio" name="look" checked={look === "reference"} onChange={() => setLook("reference")} className="mt-1" />
          <span>Copy a reference carousel: upload its slides, and new posts get the same look.</span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name="look" checked={look === "brand_kit"} onChange={() => setLook("brand_kit")} className="mt-1" />
          <span>Use the brand kit and a design prompt: describe the look, and Claude designs it with your colors, font, logo and app screens.</span>
        </label>
      </div>

      {look === "reference" ? (
        <div className="space-y-3">
          <p className="text-sm text-zinc-500">The wording, logos and photos of the reference are not reused.</p>
          {children}
          <ReferenceUploader playbookId={p.id} userId={userId} count={count} />
          {p.look_source !== "reference" && count > 0 && (
            <form action={action} className="flex items-center gap-3">
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="look_source" value="reference" />
              <SubmitButton className="btn-primary" pendingText="Saving…">
                Use these slides
              </SubmitButton>
              <Msg r={r} />
            </form>
          )}
        </div>
      ) : (
        <form action={action} ref={keepValues} className="space-y-3">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="look_source" value="brand_kit" />
          {kit ? (
            <p className="text-sm text-zinc-500">
              Your <Link href="/brand" className="underline">Brand kit</Link> has {kit}.
            </p>
          ) : (
            <p className="text-sm text-amber-800">
              Your <Link href="/brand" className="underline">Brand kit</Link> is empty. Add colors, a font or a logo there first.
            </p>
          )}
          <div>
            <label className="label" htmlFor="design_prompt">
              Design prompt
            </label>
            <textarea
              id="design_prompt"
              name="design_prompt"
              className="input min-h-32 text-sm"
              value={designPrompt}
              onChange={(e) => setDesignPrompt(e.target.value)}
              maxLength={4000}
              placeholder={
                "How the slides should look and feel, in a few sentences.\n\n" +
                "e.g. Bold and calm. Huge black headlines on white, one orange slide to open and one to close, lots of empty space. " +
                "Show the app in a phone on at least one slide. No gradients, no emoji."
              }
            />
            <p className="help">
              Only the look: topics and tone go in step 2. Leave it empty to let Claude decide. To change the look later, edit this
              and rebuild the template in step 3.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <SubmitButton className="btn-primary" pendingText="Saving…">
              Save
            </SubmitButton>
            <Msg r={r} />
          </div>
        </form>
      )}
    </div>
  );
}

function ReferenceUploader({ playbookId, userId, count }: { playbookId: string; userId: string; count: number }) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [r, setR] = useState<ActionResult>({});
  const bad = files.filter((f) => !REF_TYPES.has(f.type) || f.size > MAX_REF_BYTES);
  const problem =
    files.length > 10 ? "At most 10 slides." : bad.length ? `PNG, JPEG or WebP up to 5 MB each: ${bad.map((f) => f.name).join(", ")}` : null;

  async function upload() {
    if (!files.length || problem) return;
    setR({});
    const supabase = createClient();
    const stamp = Date.now();
    const media: { path: string; mime: "image/jpeg" | "image/png" | "image/webp" }[] = [];
    try {
      for (const [i, f] of files.entries()) {
        setBusy(`Uploading ${i + 1}/${files.length}…`);
        const path = `${userId}/playbooks/${playbookId}/ref/${stamp}-${String(i + 1).padStart(2, "0")}-${safeName(f.name)}`;
        const { error } = await supabase.storage.from("media").upload(path, f, { contentType: f.type, upsert: false });
        if (error) throw new Error(`${f.name}: ${error.message}`);
        media.push({ path, mime: f.type as (typeof media)[number]["mime"] });
      }
      setBusy("Saving…");
      setR(await setReferences(playbookId, media));
      setFiles([]);
    } catch (e) {
      setR({ error: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <FilePicker
        files={files}
        onPick={(list) => {
          setR({});
          setFiles([...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })));
        }}
        accept="image/png,image/jpeg,image/webp"
        label={count ? "Choose new slides" : "Choose slides"}
        hint="PNG, JPEG or WebP, up to 5 MB each"
        numbered
        disabled={!!busy}
      />
      <p className="help">
        Select every slide of one carousel. They&apos;re used in file-name order{count ? "; uploading replaces the current reference" : ""}.
      </p>
      {problem && <p className="text-sm text-red-600">{problem}</p>}
      <div className="flex items-center gap-3">
        {files.length > 0 && (
          <button type="button" className="btn-primary" onClick={upload} disabled={!!problem || !!busy}>
            {busy && <Spinner />}
            {busy ?? `Upload ${files.length} slide${files.length === 1 ? "" : "s"}`}
          </button>
        )}
        <Msg r={r} />
      </div>
    </div>
  );
}

/** What building a template does, for the look chosen in step 1. */
export function TemplateIntro() {
  return (
    <p className="text-sm text-zinc-500">
      {useLook().look === "brand_kit"
        ? "Claude designs a slide template from your brand kit and design prompt, then renders a sample carousel and improves it."
        : "Claude studies the reference and builds a slide template, then renders a sample carousel and corrects it against the reference."}{" "}
      Approve it once; every future carousel uses it.
    </p>
  );
}

export function TemplateActions({ playbook: p, kitReady }: { playbook: Playbook; kitReady: boolean }) {
  const [buildR, build] = useActionState<ActionResult, FormData>(requestTemplateBuild, {});
  const [approveR, approve] = useActionState<ActionResult, FormData>(approveTemplate, {});
  const { look, designPrompt } = useLook();
  const fromKit = look === "brand_kit";
  const hasTemplate = !!p.template;
  const missing = fromKit
    ? kitReady
      ? null
      : "Your brand kit is empty. Add colors, a font or a logo there first."
    : p.reference_media.length
      ? null
      : "In step 1, upload the slides of a reference carousel or choose “Use the brand kit and a design prompt”.";
  const unsaved = look !== p.look_source || (fromKit && designPrompt.trim() !== p.design_prompt);
  return (
    <div className="space-y-3">
      {!hasTemplate && p.template_status !== "building" && !missing && (
        <p className="text-sm text-zinc-700">
          {fromKit ? "Ready to build from your brand kit" + (designPrompt.trim() ? " and design prompt." : ". Without a design prompt, Claude decides the look.") : "Ready to build from your reference slides."}
        </p>
      )}
      {p.template_status === "ready" && (
        <form action={approve} className="flex items-center gap-3">
          <input type="hidden" name="id" value={p.id} />
          <SubmitButton className="btn-primary" pendingText="Approving…">
            Approve template
          </SubmitButton>
          <Msg r={approveR} />
        </form>
      )}
      {p.template_status !== "building" && (
        <form action={build} className="space-y-2">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="look_source" value={look} />
          {fromKit && <input type="hidden" name="design_prompt" value={designPrompt} />}
          {hasTemplate && (
            <textarea
              name="note"
              className="input min-h-16 text-sm"
              placeholder={
                fromKit
                  ? "What should change? e.g. bigger hook text, more empty space, show the app on slide 3. Leave empty for a completely new design."
                  : "What should change? e.g. bigger hook text, match the yellow exactly, less padding at the top"
              }
            />
          )}
          <div className="flex items-center gap-3">
            <SubmitButton className={hasTemplate ? "btn" : "btn-primary"} disabled={!!missing} pendingText="Starting…">
              {hasTemplate ? "Rebuild template" : "Build template"}
            </SubmitButton>
            {missing && <span className="text-sm text-amber-800">{missing}</span>}
            {!missing && unsaved && <span className="text-sm text-zinc-500">This also saves your choice in step 1.</span>}
            {/* While it builds the progress bar says so; afterwards "Building…" would be wrong. */}
            <Msg r={{ error: buildR.error }} />
          </div>
        </form>
      )}
    </div>
  );
}

export function GenerateNowButton({ playbook: p, writing }: { playbook: Playbook; writing: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(generateNow, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="id" value={p.id} />
      <SubmitButton className="btn-primary" disabled={p.template_status !== "approved"} pendingText="Queuing…">
        Generate candidates now
      </SubmitButton>
      {p.template_status !== "approved" && (
        <span className="text-sm text-zinc-500">
          {p.template_status === "building" ? "You can start once the template in step 3 is built and you approve it." : "Approve a template in step 3 first."}
        </span>
      )}
      <Msg r={writing ? r : { error: r.error }} />
    </form>
  );
}
