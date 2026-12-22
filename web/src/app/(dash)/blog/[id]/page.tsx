import { BLOG_INTENTS, type BlogArticle, type BlogCheck, blogChecks, type BlogSettings } from "@ma/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { blogPreviewHtml } from "@/lib/blog-preview";
import { setAside, unpublishArticle, writeNow } from "../actions";
import { ArticleForm, NotesForm, RewriteForm } from "../forms";

function Checks({ checks }: { checks: BlogCheck[] }) {
  if (checks.length === 0) return <p className="text-sm text-emerald-700">The automatic checks found nothing to fix.</p>;
  return (
    <ul className="space-y-1 text-sm">
      {checks.map((c, i) => (
        <li key={i} className={`rounded-md p-2 ${c.level === "block" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>
          {c.level === "block" && <strong>Fix before publishing: </strong>}
          {c.message}
        </li>
      ))}
    </ul>
  );
}

export default async function BlogArticlePage({ params }: PageProps<"/blog/[id]">) {
  const { id } = await params;
  const { supabase, brand } = await requireBrand();
  const { data: a } = await supabase.from("blog_articles").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<BlogArticle>();
  if (!a) notFound();
  const { data: s } = await supabase.from("blog_settings").select("site_host, author, tagline").eq("brand_id", brand.id).maybeSingle<Pick<BlogSettings, "site_host" | "author" | "tagline">>();
  const { data: others } = await supabase.from("blog_articles").select("title, query").eq("brand_id", brand.id).neq("id", a.id).in("status", ["review", "published"]).returns<{ title: string; query: string }[]>();
  const host = s?.site_host ?? "";
  const written = a.status === "review" || a.status === "published";

  return (
    <div className="space-y-4">
      {a.status === "writing" && <AutoRefresh ms={5000} />}
      <Link href="/blog" className="text-xs text-zinc-500 hover:underline">← All articles</Link>
      {a.last_error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{a.last_error}</p>}

      {!written ? (
        <section className="card max-w-3xl space-y-4">
          <h2 className="text-base font-semibold">{a.title}</h2>
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-zinc-500">People search</dt><dd>{a.query || "—"}</dd>
            <dt className="text-zinc-500">Type</dt><dd>{BLOG_INTENTS[a.intent]}</dd>
            <dt className="text-zinc-500">Why</dt><dd>{a.reason || "—"}</dd>
          </dl>
          {a.status === "writing" && <Working>{a.research ? "Writing and checking the article…" : "Researching…"}</Working>}
          {a.status === "idea" && (
            <>
              <NotesForm a={a} />
              <form action={writeNow} className="border-t border-zinc-100 pt-4">
                <input type="hidden" name="id" value={a.id} />
                <SubmitButton className="btn-primary" pendingText="Starting…">Write now</SubmitButton>
              </form>
            </>
          )}
        </section>
      ) : (
        <div className="grid gap-6 xl:grid-cols-2">
          <div className="space-y-6">
            <section className="card space-y-2">
              <h2 className="font-semibold">Check before you publish</h2>
              <Checks checks={[...blogChecks(a, brand, others ?? [], a.query), ...a.checks]} />
            </section>
            <section className="card space-y-4">
              {/* Remounts with the new text after a rewrite or a save. */}
              <ArticleForm key={a.updated_at} a={a} host={host} />
            </section>
            {a.status === "review" && <section className="card"><RewriteForm id={a.id} /></section>}
            <section className="card flex flex-wrap items-center gap-3 text-sm">
              {a.status === "published" ? (
                <>
                  <a href={`https://${host}/blog/${a.slug}`} target="_blank" rel="noreferrer" className="btn">View on the website ↗</a>
                  <form action={unpublishArticle}>
                    <input type="hidden" name="id" value={a.id} />
                    <SubmitButton className="btn-danger" pendingText="Taking it down…">Take off the website</SubmitButton>
                  </form>
                </>
              ) : (
                <form action={setAside}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="from" value="article" />
                  <SubmitButton>Dismiss</SubmitButton>
                </form>
              )}
              {a.sources.length > 0 && <span className="text-zinc-500">{a.sources.length} source{a.sources.length === 1 ? "" : "s"} linked</span>}
            </section>
          </div>
          <section className="card h-fit space-y-2 xl:sticky xl:top-4">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-semibold">Preview <span className="font-normal text-zinc-400">of the saved version</span></h2>
              {a.slug && <a href={`/blog/${a.id}/preview`} target="_blank" rel="noreferrer" className="text-sm text-zinc-500 underline">Full page ↗</a>}
            </div>
            {/* No allow-scripts, so nothing in the article can run. Some browsers block a frame without allow-same-origin. */}
            {a.slug && <iframe key={a.updated_at} srcDoc={blogPreviewHtml(brand, s, { ...a, slug: a.slug })} title="Article preview" sandbox="allow-same-origin" className="h-[80vh] w-full rounded-md border border-zinc-200" />}
          </section>
        </div>
      )}
    </div>
  );
}
