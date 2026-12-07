"use client";
import { buildUgcFindPrompt, UGC_CSV_EXAMPLE, UGC_CSV_TEMPLATE, type UgcBrief, type UgcBriefField, UGC_MAILBOX_PRESETS, type UgcMailboxPreset } from "@ma/core";
import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, checkMailNow, importCreators, saveBrief, saveCreator, saveMailbox } from "./actions";

export function Result({ state }: { state: ActionResult }) {
  return (
    <>
      {state.ok && <p className="text-sm text-emerald-700">{state.ok}</p>}
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.details && state.details.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-zinc-500">
          {state.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function CsvDownloads() {
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" onClick={() => download("creators-template.csv", UGC_CSV_TEMPLATE)}>
        CSV template
      </button>
      <button type="button" className="btn" onClick={() => download("creators-example.csv", UGC_CSV_EXAMPLE)}>
        Example (3 made-up creators)
      </button>
    </div>
  );
}

function Field({ f, value, onChange }: { f: UgcBriefField; value: string; onChange?: (v: string) => void }) {
  const common = {
    id: `ugc-${f.key}`,
    name: f.key,
    className: "input",
    placeholder: f.example,
    ...(onChange ? { value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) } : { defaultValue: value }),
  };
  return (
    <div>
      <label className="label" htmlFor={common.id}>
        {f.label}
      </label>
      {f.multiline ? <textarea rows={2} {...common} /> : <input {...common} />}
      {f.help && <p className="help">{f.help}</p>}
    </div>
  );
}

/** "Find creators": the brief on the left, the live prompt on the right. */
export function FindForm({ fields, initial }: { fields: readonly UgcBriefField[]; initial: UgcBrief }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveBrief, {});
  const [brief, setBrief] = useState<UgcBrief>(initial);
  const [copied, setCopied] = useState(false);
  const prompt = useMemo(() => buildUgcFindPrompt(brief), [brief]);
  const missing = fields.filter((f) => !brief[f.key as keyof UgcBrief]?.trim()).length;

  async function copy() {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
      <form action={action} className="card h-fit space-y-3">
        <div>
          <h2 className="font-semibold">1. Who to find</h2>
          <p className="help">These shape the search. Empty fields stay as placeholders, and the agent will ask for them.</p>
        </div>
        {fields.map((f) => (
          <Field key={f.key} f={f} value={brief[f.key as keyof UgcBrief] ?? ""} onChange={(v) => setBrief((b) => ({ ...b, [f.key]: v }))} />
        ))}
        <div className="flex items-center gap-3">
          <SubmitButton className="btn-primary" pendingText="Saving…">
            Save
          </SubmitButton>
          <Result state={state} />
        </div>
      </form>

      <div className="space-y-6">
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-semibold">2. Run it in your agent</h2>
            <button type="button" className="btn-primary ml-auto" onClick={copy}>
              {copied ? "Copied" : "Copy prompt"}
            </button>
          </div>
          <p className="help">
            Paste it into an agent that can browse the web: Claude (with the browser or Claude in Chrome), Claude Code, Codex or
            similar. It searches public profiles slowly, never signs in, and returns <code>creators.csv</code>.
            {missing > 0 && ` ${missing} field${missing === 1 ? " is" : "s are"} still empty.`}
          </p>
          <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 p-3 text-xs text-zinc-700">{prompt}</pre>
        </section>
        <section className="card space-y-3">
          <h2 className="font-semibold">3. Import the list</h2>
          <p className="text-sm text-zinc-600">
            Upload the agent&rsquo;s <code>creators.csv</code> on the <Link className="underline" href="/ugc">Creators</Link> tab. Any list
            in this format works, from any source.
          </p>
          <CsvDownloads />
        </section>
      </div>
    </div>
  );
}

/** The offer part of the brief (used to draft emails). */
export function OfferForm({ fields, initial }: { fields: readonly UgcBriefField[]; initial: UgcBrief }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveBrief, {});
  return (
    <form action={action} className="card h-fit space-y-3">
      <div>
        <h2 className="font-semibold">Your offer</h2>
        <p className="help">Claude writes every email from these. You read and can edit each one before approving it.</p>
      </div>
      {fields.map((f) => (
        <Field key={f.key} f={f} value={initial[f.key as keyof UgcBrief] ?? ""} />
      ))}
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Saving…">
          Save offer
        </SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

export interface MailboxValues {
  from_name: string;
  from_email: string;
  username: string;
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
  daily_limit: number;
  paused: boolean;
  has_password: boolean;
}

export function MailboxForm({ initial }: { initial: MailboxValues }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveMailbox, {});
  const [v, setV] = useState(initial);
  const presetOf = (): UgcMailboxPreset =>
    (Object.entries(UGC_MAILBOX_PRESETS).find(([k, p]) => k !== "custom" && p.smtp_host === v.smtp_host)?.[0] as UgcMailboxPreset) ?? "custom";
  const [preset, setPreset] = useState<UgcMailboxPreset>(initial.smtp_host ? presetOf() : "gmail");
  const set = (k: keyof MailboxValues, val: string | number | boolean) => setV((x) => ({ ...x, [k]: val }));

  function choose(p: UgcMailboxPreset) {
    setPreset(p);
    const d = UGC_MAILBOX_PRESETS[p];
    if (p !== "custom") setV((x) => ({ ...x, smtp_host: d.smtp_host, smtp_port: d.smtp_port, imap_host: d.imap_host, imap_port: d.imap_port }));
  }

  const input = (k: "from_name" | "from_email" | "username" | "smtp_host" | "imap_host", props: Record<string, unknown> = {}) => (
    <input className="input" id={`mb-${k}`} name={k} value={v[k]} onChange={(e) => set(k, e.target.value)} {...props} />
  );

  return (
    <form action={action} className="card h-fit space-y-3">
      <div>
        <h2 className="font-semibold">Mailbox</h2>
        <p className="help">
          Offers go out from your own mailbox, and replies are read from its inbox, so you answer creators as usual. Use an app
          password, not your normal password. Consider a separate address or domain for outreach.
        </p>
      </div>
      <div>
        <label className="label" htmlFor="mb-preset">Provider</label>
        <select id="mb-preset" className="input" value={preset} onChange={(e) => choose(e.target.value as UgcMailboxPreset)}>
          {Object.entries(UGC_MAILBOX_PRESETS).map(([k, p]) => (
            <option key={k} value={k}>
              {p.label}
            </option>
          ))}
        </select>
        <p className="help">{UGC_MAILBOX_PRESETS[preset].help}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="mb-from_name">Sender name</label>
          {input("from_name", { placeholder: "Alex from Flashblock" })}
        </div>
        <div>
          <label className="label" htmlFor="mb-from_email">Send from</label>
          {input("from_email", { type: "email", placeholder: "alex@yourbrand.com", required: true })}
        </div>
        <div>
          <label className="label" htmlFor="mb-username">Username</label>
          {input("username", { placeholder: "usually the same address" })}
        </div>
        <div>
          <label className="label" htmlFor="mb-password">App password</label>
          <input className="input" id="mb-password" name="password" type="password" autoComplete="new-password" placeholder={initial.has_password ? "saved (leave empty to keep)" : "xxxx xxxx xxxx xxxx"} />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-[3fr_1fr_3fr_1fr]">
        <div>
          <label className="label" htmlFor="mb-smtp_host">SMTP server</label>
          {input("smtp_host", { required: true, readOnly: preset !== "custom" })}
        </div>
        <div>
          <label className="label" htmlFor="mb-smtp_port">Port</label>
          <input className="input" id="mb-smtp_port" name="smtp_port" type="number" value={v.smtp_port} onChange={(e) => set("smtp_port", Number(e.target.value))} readOnly={preset !== "custom"} />
        </div>
        <div>
          <label className="label" htmlFor="mb-imap_host">IMAP server</label>
          {input("imap_host", { required: true, readOnly: preset !== "custom" })}
        </div>
        <div>
          <label className="label" htmlFor="mb-imap_port">Port</label>
          <input className="input" id="mb-imap_port" name="imap_port" type="number" value={v.imap_port} onChange={(e) => set("imap_port", Number(e.target.value))} readOnly={preset !== "custom"} />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="mb-daily_limit">New emails per day, at most</label>
          <input className="input" id="mb-daily_limit" name="daily_limit" type="number" min={1} max={200} value={v.daily_limit} onChange={(e) => set("daily_limit", Number(e.target.value))} />
          <p className="help">Start low (20–30) on a new address so emails don&rsquo;t land in spam. Follow-ups count too.</p>
        </div>
        <label className="mt-6 flex items-start gap-2 text-sm">
          <input type="checkbox" name="paused" checked={v.paused} onChange={(e) => set("paused", e.target.checked)} className="mt-1" />
          <span>
            Pause sending
            <span className="block text-xs text-zinc-500">No offers or follow-ups go out; replies are still read.</span>
          </span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Connecting…">
          Save and test connection
        </SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

export function CheckNowButton() {
  const [state, action] = useActionState<ActionResult, FormData>(checkMailNow, {});
  return (
    <form action={action} className="flex items-center gap-2">
      <SubmitButton pendingText="Starting…">Check mail now</SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function ImportForm() {
  const [state, action] = useActionState<ActionResult, FormData>(importCreators, {});
  return (
    <form action={action} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input type="file" name="file" accept=".csv,text/csv" required className="text-sm file:mr-2 file:rounded-md file:border file:border-zinc-300 file:bg-white file:px-3 file:py-1.5 file:text-sm" />
        <SubmitButton className="btn-primary" pendingText="Importing…">
          Import CSV
        </SubmitButton>
      </div>
      <Result state={state} />
    </form>
  );
}

export function CreatorForm({ c, editable }: { c: { id: string; contact_email: string | null; email_subject: string | null; email_body: string | null; follow_up_1_body: string | null; follow_up_2_body: string | null; notes: string | null }; editable: boolean }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveCreator, {});
  const ta = (name: "email_body" | "follow_up_1_body" | "follow_up_2_body", label: string, rows: number) => (
    <div>
      <label className="label" htmlFor={`c-${name}`}>{label}</label>
      <textarea id={`c-${name}`} name={name} className="input font-mono text-xs" rows={rows} defaultValue={c[name] ?? ""} readOnly={!editable} />
    </div>
  );
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={c.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="c-contact_email">Email</label>
          <input id="c-contact_email" name="contact_email" type="email" className="input" defaultValue={c.contact_email ?? ""} readOnly={!editable} />
        </div>
        <div>
          <label className="label" htmlFor="c-email_subject">Subject</label>
          <input id="c-email_subject" name="email_subject" className="input" defaultValue={c.email_subject ?? ""} readOnly={!editable} />
        </div>
      </div>
      {ta("email_body", "First email", 10)}
      {ta("follow_up_1_body", "Follow-up 1 (after 4 days without a reply)", 3)}
      {ta("follow_up_2_body", "Follow-up 2 (7 days later, the last one)", 3)}
      <div>
        <label className="label" htmlFor="c-notes">Notes</label>
        <textarea id="c-notes" name="notes" className="input" rows={2} defaultValue={c.notes ?? ""} />
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
        {!editable && <span className="text-xs text-zinc-500">Emails were already sent; only the notes can change.</span>}
        <Result state={state} />
      </div>
    </form>
  );
}
