import { BLOG_INTENTS, type BlogArticle, type BlogSettings } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { setAside, writeNow } from "./actions";
import { AddTopicForm, FindTopicsButton } from "./forms";

type Row = Pick<BlogArticle, "id" | "status" | "title" | "query" | "intent" | "reason" | "priority" | "slug" | "description" | "last_error" | "published_at" | "created_at">;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

function IdButton({ id, action, children, className }: { id: string; action: (f: FormData) => Promise<void>; children: string; className?: string }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <SubmitButton className={className}>{children}</SubmitButton>
    </form>
  );
}

export default async function BlogPage() {
  const { supabase, brand } = await requireBrand();
  const { data: s } = await supabase.from("blog_settings").select("*").eq("brand_id", brand.id).maybeSingle<BlogSettings>();
  const { data } = await supabase
    .from("blog_articles")
    .select("id, status, title, query, intent, reason, priority, slug, description, last_error, published_at, created_at")
    .eq("brand_id", brand.id)
    .order("priority", { ascending: false })
    .order("created_at")
    .limit(500)
    .returns<Row[]>();
  const rows = data ?? [];
  const by = (status: Row["status"]) => rows.filter((r) => r.status === status);
  const ideas = by("idea");
  const writing = by("writing");
  const review = by("review");
  const published = by("published").sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
  const dismissed = by("dismissed");

  if (!s) {
    return (
      <section className="card max-w-2xl space-y-3 text-sm">
        <h2 className="text-base font-semibold">Set up the blog</h2>
        <p className="text-zinc-600">Choose the website, the schedule and what to write about. Then Claude looks for topics.</p>
        <Link href="/blog/settings" className="btn-primary">Open settings</Link>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {(writing.length > 0 || s.finding_topics) && <AutoRefresh ms={5000} />}
      <p className="text-sm text-zinc-600">
        {s.active ? `One article every ${s.run_days.map((d) => DAYS[d]).join(", ")} at ${s.run_time}.` : "The schedule is off, so articles are only written when you click “Write now”."}{" "}
        <Link href="/blog/settings" className="underline">Change</Link>
      </p>
      {s.last_error && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{s.last_error}</p>}

      {writing.length > 0 && (
        <section className="card space-y-2">
          {writing.map((a) => (
            <Working key={a.id}>Writing “{a.title}”. Research and writing take several minutes.</Working>
          ))}
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="font-semibold">Waiting for your approval</h2>
        {review.length === 0 ? (
          <p className="text-sm text-zinc-400">Nothing to approve.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {review.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="max-w-3xl">
                  <Link href={`/blog/${a.id}`} className="font-medium hover:underline">{a.title}</Link>
                  <p className="text-sm text-zinc-500">{a.description}</p>
                  {a.last_error && <p className="text-xs text-red-600">{a.last_error}</p>}
                </div>
                <Link href={`/blog/${a.id}`} className="btn-primary">Read and approve</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold">Topics <span className="font-normal text-zinc-400">{ideas.length}</span></h2>
          <FindTopicsButton busy={s.finding_topics} />
        </div>
        <AddTopicForm />
        {ideas.length === 0 ? (
          <p className="text-sm text-zinc-400">{s.finding_topics ? "Claude is searching for what people ask." : "No topics yet."}</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {ideas.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3 last:pb-0">
                <div className="max-w-3xl">
                  <Link href={`/blog/${a.id}`} className="font-medium hover:underline">{a.title}</Link>
                  <span className="ml-2 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">{BLOG_INTENTS[a.intent]}</span>
                  <span className="ml-1 whitespace-nowrap text-xs text-zinc-400">priority {a.priority}</span>
                  <p className="text-sm text-zinc-500">{a.reason}</p>
                  {a.last_error && <p className="text-xs text-red-600">{a.last_error}</p>}
                </div>
                <div className="flex gap-2">
                  <IdButton id={a.id} action={writeNow}>Write now</IdButton>
                  <IdButton id={a.id} action={setAside}>Dismiss</IdButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Published <span className="font-normal text-zinc-400">{published.length}</span></h2>
        {published.length === 0 ? (
          <p className="text-sm text-zinc-400">Nothing published yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {published.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                <Link href={`/blog/${a.id}`} className="font-medium hover:underline">{a.title}</Link>
                <span className="text-zinc-500">
                  {day(a.published_at)} ·{" "}
                  <a href={`https://${s.site_host}/blog/${a.slug}`} target="_blank" rel="noreferrer" className="underline">View ↗</a>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {dismissed.length > 0 && (
        <details className="text-sm text-zinc-500">
          <summary className="cursor-pointer">Dismissed ({dismissed.length})</summary>
          <ul className="mt-2 space-y-1">
            {dismissed.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <span>{a.title}</span>
                <IdButton id={a.id} action={setAside} className="text-xs underline">Bring back</IdButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
