"use client";
import type { Playbook } from "@ma/core";
import Link from "next/link";
import { useActionState, useState } from "react";
import { FilePicker } from "@/components/file-picker";
import { Spinner } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { createClient } from "@/lib/supabase/browser";
import { type ActionResult, approveTemplate, deletePlaybook, generateNow, requestTemplateBuild, savePlaybook, setReferences } from "../actions";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const REF_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_REF_BYTES = 5 * 1024 * 1024;

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <p className="text-sm text-red-600">{r.error}</p>;
  if (r.ok) return <p className="text-sm text-emerald-700">{r.ok}</p>;
  return null;
}

type Acc = { id: string; handle: string; locale: string; status: string };

export function SettingsForm({ playbook: p, accounts, activePainPoints }: { playbook: Playbook; accounts: Acc[]; activePainPoints: number }) {
  const [r, action] = useActionState<ActionResult, FormData>(savePlaybook, {});
  const [topics, setTopics] = useState(p.topic_source);
  const selected = new Set(p.target_account_ids);
  return (
    <form action={action} className="space-y-4">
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
              From <Link href="/audiences" className="underline">Audiences</Link>: one set of candidates for every active pain point
              per run ({activePainPoints} active now). The brief below still sets the tone and format.
            </span>
          </label>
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

export function ReferenceUploader({ playbookId, userId, count }: { playbookId: string; userId: string; count: number }) {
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

export function TemplateActions({ playbook: p }: { playbook: Playbook }) {
  const [buildR, build] = useActionState<ActionResult, FormData>(requestTemplateBuild, {});
  const [approveR, approve] = useActionState<ActionResult, FormData>(approveTemplate, {});
  const hasTemplate = !!p.template;
  return (
    <div className="space-y-3">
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
          {hasTemplate && (
            <textarea
              name="note"
              className="input min-h-16 text-sm"
              placeholder="What should change? e.g. bigger hook text, match the yellow exactly, less padding at the top"
            />
          )}
          <div className="flex items-center gap-3">
            <SubmitButton disabled={p.reference_media.length === 0} pendingText="Queuing…">
              {hasTemplate ? "Rebuild template" : "Build template"}
            </SubmitButton>
            {p.reference_media.length === 0 && <span className="text-sm text-zinc-500">Upload the reference slides in step 1 first.</span>}
            <Msg r={buildR} />
          </div>
        </form>
      )}
    </div>
  );
}

export function GenerateNowButton({ playbook: p }: { playbook: Playbook }) {
  const [r, action] = useActionState<ActionResult, FormData>(generateNow, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="id" value={p.id} />
      <SubmitButton className="btn-primary" disabled={p.template_status !== "approved"} pendingText="Queuing…">
        Generate candidates now
      </SubmitButton>
      {p.template_status !== "approved" && <span className="text-sm text-zinc-500">Approve a template in step 3 first.</span>}
      <Msg r={r} />
    </form>
  );
}
