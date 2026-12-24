"use client";
import { BLOG_INTENTS, type BlogArticle, BLOG_DESCRIPTION, type BlogSettings, BLOG_TITLE_MAX } from "@ma/core";
import { useActionState, useState } from "react";
import { keepValues } from "@/components/keep-values";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, addTopic, findTopics, publishArticle, rewriteArticle, saveArticle, saveNotes, saveSettings } from "./actions";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function Result({ state }: { state: ActionResult }) {
  if (state.error) return <p className="text-sm text-red-600">{state.error}</p>;
  return state.ok ? <p className="text-sm text-emerald-700">{state.ok}</p> : null;
}

export function SettingsForm({ s, timezones }: { s: Omit<BlogSettings, "brand_id" | "last_run_on" | "last_error" | "finding_topics">; timezones: string[] }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveSettings, {});
  return (
    <form action={action} ref={keepValues} className="card max-w-3xl space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="site_host">Website</label>
          <input id="site_host" name="site_host" className="input" defaultValue={s.site_host} placeholder="flashblock.app" required />
          <p className="help">Articles appear at this address, under /blog.</p>
        </div>
        <div>
          <label className="label" htmlFor="author">Author shown</label>
          <input id="author" name="author" className="input" defaultValue={s.author} placeholder="The Flashblock team" />
          <p className="help">Use a person&rsquo;s name only if they stand behind the articles.</p>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="tagline">Line about the app</label>
        <input id="tagline" name="tagline" className="input" defaultValue={s.tagline} placeholder="Your apps stay locked until today's flashcards are done." />
        <p className="help">Shown under each article, next to the App Store button.</p>
      </div>
      <div>
        <label className="label" htmlFor="directions">What to write about, and what to avoid</label>
        <textarea id="directions" name="directions" rows={5} className="input" defaultValue={s.directions} placeholder="Favour people comparing study apps and app blockers. Avoid medical claims about attention or addiction." />
      </div>
      <fieldset className="space-y-2">
        <legend className="label">Schedule</legend>
        <div className="flex flex-wrap gap-3 text-sm">
          {DAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1">
              <input type="checkbox" name="run_days" value={i} defaultChecked={s.run_days.includes(i)} /> {d}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input name="run_time" type="time" aria-label="Time" className="input w-32" defaultValue={s.run_time} required />
          <select name="timezone" aria-label="Time zone" className="input w-64" defaultValue={s.timezone}>
            {timezones.map((t) => <option key={t}>{t}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={s.active} /> Write one article on each of these days
        </label>
        <p className="help">Paused while 3 articles are waiting for you.</p>
      </fieldset>
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Saving…">Save</SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

export function FindTopicsButton({ busy }: { busy: boolean }) {
  const [state, action] = useActionState<ActionResult>(findTopics, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <SubmitButton disabled={busy} pendingText="Starting…">{busy ? "Searching for topics…" : "Find topics"}</SubmitButton>
      {state.error && <Result state={state} />}
    </form>
  );
}

export function AddTopicForm() {
  const [state, action] = useActionState<ActionResult, FormData>(addTopic, {});
  return (
    <details className="rounded-md border border-zinc-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">Add your own topic</summary>
      <form action={action} className="mt-3 space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <input name="title" aria-label="Topic" className="input" placeholder="What I learned from locking TikTok for 30 days" required />
          <select name="intent" aria-label="Type" className="input" defaultValue="guide">
            {Object.entries(BLOG_INTENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <textarea name="owner_notes" aria-label="Your notes" rows={3} className="input" placeholder="Your own numbers, experience or examples. The article is built around them." />
        <div className="flex items-center gap-3">
          <SubmitButton pendingText="Adding…">Add topic</SubmitButton>
          <Result state={state} />
        </div>
      </form>
    </details>
  );
}

export function NotesForm({ a }: { a: Pick<BlogArticle, "id" | "owner_notes" | "priority"> }) {
  const [state, action] = useActionState<ActionResult, FormData>(saveNotes, {});
  return (
    <form action={action} ref={keepValues} className="space-y-3">
      <input type="hidden" name="id" value={a.id} />
      <div>
        <label className="label" htmlFor="owner_notes">Your own experience or examples</label>
        <textarea id="owner_notes" name="owner_notes" rows={5} className="input" defaultValue={a.owner_notes} placeholder="Numbers, a story, a screenshot you describe. Google and readers value what no other page has." />
      </div>
      <div>
        <label className="label" htmlFor="priority">Priority</label>
        <select id="priority" name="priority" className="input w-40" defaultValue={a.priority}>
          <option value={5}>5 (write first)</option>
          <option value={4}>4</option>
          <option value={3}>3</option>
          <option value={2}>2</option>
          <option value={1}>1</option>
        </select>
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Saving…">Save</SubmitButton>
        <Result state={state} />
      </div>
    </form>
  );
}

function Count({ n, max }: { n: number; max: number }) {
  return <span className={`text-xs ${n > max ? "text-amber-700" : "text-zinc-400"}`}>{n}/{max}</span>;
}

/** Approving publishes the text in this form, including edits that weren't saved yet. */
export function ArticleForm({ a, host }: { a: Pick<BlogArticle, "id" | "status" | "title" | "slug" | "description" | "body_md" | "published_at">; host: string }) {
  const [saveState, save] = useActionState<ActionResult, FormData>(saveArticle, {});
  const [publishState, publish] = useActionState<ActionResult, FormData>(publishArticle, {});
  const [title, setTitle] = useState(a.title);
  const [description, setDescription] = useState(a.description);
  const [slug, setSlug] = useState(a.slug ?? "");
  const [body, setBody] = useState(a.body_md);
  const live = a.status === "published";
  return (
    <form action={save} className="space-y-3">
      <input type="hidden" name="id" value={a.id} />
      <div>
        <div className="flex items-end justify-between"><label className="label" htmlFor="title">Title</label><Count n={title.length} max={BLOG_TITLE_MAX} /></div>
        <input id="title" name="title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="slug">Web address</label>
        <div className="flex items-center gap-1 text-sm text-zinc-500">
          <span className="whitespace-nowrap">{host}/blog/</span>
          <input id="slug" name="slug" className="input text-zinc-900" value={slug} onChange={(e) => setSlug(e.target.value)} readOnly={!!a.published_at} />
        </div>
        {a.published_at && <p className="help">Fixed since the first publication, so links to it keep working.</p>}
      </div>
      <div>
        <div className="flex items-end justify-between"><label className="label" htmlFor="description">Search description</label><Count n={description.length} max={BLOG_DESCRIPTION.max} /></div>
        <textarea id="description" name="description" rows={2} className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="body_md">Article (Markdown)</label>
        <textarea id="body_md" name="body_md" rows={24} className="input font-mono text-xs leading-5" value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!live && <SubmitButton formAction={publish} className="btn-primary" pendingText="Publishing…">Approve and publish</SubmitButton>}
        <SubmitButton formAction={save} className={live ? "btn-primary" : "btn"} pendingText="Saving…">{live ? "Save to the website" : "Save"}</SubmitButton>
      </div>
      <Result state={publishState} />
      <Result state={saveState} />
    </form>
  );
}

export function RewriteForm({ id }: { id: string }) {
  const [state, action] = useActionState<ActionResult, FormData>(rewriteArticle, {});
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <label className="label" htmlFor="rewrite_note">Ask for changes</label>
      <textarea id="rewrite_note" name="rewrite_note" rows={2} className="input" placeholder="Shorter intro, and add how it works on iPad." />
      <label className="flex items-center gap-2 text-sm text-zinc-600">
        <input type="checkbox" name="research_again" /> Research it again first
      </label>
      <div className="flex items-center gap-3">
        <SubmitButton pendingText="Starting…">Rewrite</SubmitButton>
        <Result state={state} />
      </div>
      <p className="help">The rewrite replaces the text above, starting from the last saved version.</p>
    </form>
  );
}
