import {
  BLOG_MAX_WAITING,
  BLOG_MIN_IDEAS,
  type BlogArticle,
  type BlogCheck,
  type BlogDraft,
  BlogDraftSchema,
  blogArticleResearchRequest,
  blogDueDate,
  blogEditorSystem,
  blogEditRequest,
  BlogEditSchema,
  type BlogResearch,
  blogResearchSystem,
  type BlogSettings,
  blogTopicsRequest,
  blogTopicsResearchRequest,
  BlogTopicsSchema,
  blogWriteRequest,
  blogWriterSystem,
  type Brand,
  dropUnknownLinks,
  freeSlug,
  isSameTopic,
  usedSources,
} from "@ma/core";
import type { StructuredStream, WebResearch } from "../claude";
import { audit, type Db } from "../db";
import { PermanentJobError } from "../generation";
import type { HandlerResult } from "../jobs";
import { log } from "../log";

export interface BlogDeps {
  db: Db;
  claude: () => StructuredStream;
  research: () => WebResearch;
  /** Writes and checks. */
  model: string;
  now?: () => Date;
}

const TOPICS_PER_SEARCH = 10;

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};
const today = (deps: BlogDeps) => (deps.now?.() ?? new Date()).toISOString().slice(0, 10);

async function loadBlog(db: Db, brandId: string): Promise<{ settings: BlogSettings; brand: Brand }> {
  const settings = must(await db.from("blog_settings").select("*").eq("brand_id", brandId).maybeSingle<BlogSettings>(), "blog_settings");
  const brand = must(await db.from("brands").select("*").eq("id", brandId).maybeSingle<Brand>(), "brands");
  if (!settings || !brand) throw new PermanentJobError("Save the blog settings first (Blog → Settings).");
  return { settings, brand };
}

async function enqueue(db: Db, job: { type: string; payload: Record<string, unknown>; dedupe_key: string; owner_id: string | null }) {
  const { error } = await db.from("jobs").insert({ ...job, max_attempts: 3 });
  if (error && !error.message.includes("duplicate key")) throw new Error(`enqueue ${job.type}: ${error.message}`);
}

/** Moves an idea to "writing" and queues it. False if it wasn't an idea any more. */
async function startArticle(db: Db, id: string, ownerId: string | null): Promise<boolean> {
  const claimed = must(await db.from("blog_articles").update({ status: "writing", research: null, last_error: null }).eq("id", id).eq("status", "idea").select("id").maybeSingle(), "start article");
  if (!claimed) return false;
  await enqueue(db, { owner_id: ownerId, type: "blog_write_article", payload: { article_id: id }, dedupe_key: `blog:${id}` });
  return true;
}

async function bestIdea(db: Db, brandId: string): Promise<{ id: string } | null> {
  return must(
    await db.from("blog_articles").select("id").eq("brand_id", brandId).eq("status", "idea").order("priority", { ascending: false }).order("created_at").limit(1).maybeSingle<{ id: string }>(),
    "best idea",
  );
}

// ---------------------------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------------------------

export async function handleBlogFindTopics(deps: BlogDeps, payload: { brand_id: string; then_write?: boolean }): Promise<HandlerResult> {
  const { db } = deps;
  const { settings, brand } = await loadBlog(db, payload.brand_id);
  // Dismissed topics count as covered, so they don't come back.
  const existing = must(await db.from("blog_articles").select("title, query").eq("brand_id", brand.id).returns<{ title: string; query: string }[]>(), "articles") ?? [];
  const audiences =
    must(
      await db.from("audiences").select("name, description, pain_points(description, active)").eq("brand_id", brand.id).eq("active", true)
        .returns<{ name: string; description: string; pain_points: { description: string; active: boolean }[] }[]>(),
      "audiences",
    ) ?? [];
  const covered = existing.map((e) => (e.query ? `${e.title} (${e.query})` : e.title));

  const found = await deps.research()({
    model: deps.model,
    system: blogResearchSystem(brand),
    prompt: blogTopicsResearchRequest({
      host: settings.site_host,
      directions: settings.directions,
      audiences: audiences.map((a) => [a.name, a.description, ...a.pain_points.filter((p) => p.active).map((p) => p.description)].filter(Boolean).join("; ")),
      existing: covered,
      today: today(deps),
    }),
    maxSearches: 12,
  });
  const { topics } = await deps.claude()({
    model: deps.model,
    system: blogResearchSystem(brand),
    messages: [{ role: "user", content: blogTopicsRequest({ notes: found.text, existing: covered, count: TOPICS_PER_SEARCH }) }],
    schema: BlogTopicsSchema,
    effort: "medium",
    maxTokens: 16000,
  });

  const kept: { title: string; query: string }[] = [];
  const rows = [];
  for (const t of topics.slice(0, TOPICS_PER_SEARCH)) {
    const title = t.title.trim().slice(0, 200);
    const query = t.query.trim().slice(0, 200);
    if (!title || [...existing, ...kept].some((o) => isSameTopic(o.title, title) || (o.query && query && isSameTopic(o.query, query)))) continue;
    kept.push({ title, query });
    rows.push({ brand_id: brand.id, title, query, intent: t.intent, reason: t.reason.trim().slice(0, 1000), priority: Math.min(5, Math.max(1, Math.round(t.priority))) });
  }
  if (rows.length) must(await db.from("blog_articles").insert(rows).select("id"), "save topics");
  must(await db.from("blog_settings").update({ finding_topics: false, last_error: rows.length ? null : "The last search found no new topics worth a page." }).eq("brand_id", brand.id).select("brand_id"), "blog_settings");
  log.info("blog topics found", { brand: brand.id, proposed: topics.length, added: rows.length });

  if (payload.then_write) {
    const idea = await bestIdea(db, brand.id);
    if (idea) await startArticle(db, idea.id, brand.owner_id);
  }
  return { type: "done" };
}

// ---------------------------------------------------------------------------------------------
// Writing: research, then write + check. One step per run, so due posts are published in between.
// ---------------------------------------------------------------------------------------------

export async function handleBlogWriteArticle(deps: BlogDeps, payload: { article_id: string }): Promise<HandlerResult> {
  const { db } = deps;
  const a = must(await db.from("blog_articles").select("*").eq("id", payload.article_id).maybeSingle<BlogArticle>(), "blog_articles");
  if (!a || a.status !== "writing") return { type: "done" };
  const { settings, brand } = await loadBlog(db, a.brand_id);

  if (!a.research) {
    const r = await deps.research()({ model: deps.model, system: blogResearchSystem(brand), prompt: blogArticleResearchRequest(a, today(deps)) });
    const research: BlogResearch = { notes: r.text, sources: r.sources };
    must(await db.from("blog_articles").update({ research }).eq("id", a.id).eq("status", "writing").select("id"), "save research");
    return { type: "reschedule", runAt: deps.now?.() ?? new Date() };
  }

  const others = must(await db.from("blog_articles").select("id, title, slug, status").eq("brand_id", a.brand_id).not("slug", "is", null).returns<{ id: string; title: string; slug: string; status: string }[]>(), "articles") ?? [];
  const published = others.filter((o) => o.id !== a.id && o.status === "published");
  const draft: BlogDraft = await deps.claude()({
    model: deps.model,
    system: blogWriterSystem(brand, settings.site_host, settings.directions),
    messages: [{ role: "user", content: blogWriteRequest({ article: a, research: a.research, published, today: today(deps) }) }],
    schema: BlogDraftSchema,
    effort: "high",
    maxTokens: 32000,
  });
  const edited = await deps.claude()({
    model: deps.model,
    system: blogEditorSystem(brand),
    messages: [{ role: "user", content: blogEditRequest({ draft, research: a.research, ownerNotes: a.owner_notes }) }],
    schema: BlogEditSchema,
    effort: "high",
    maxTokens: 32000,
  });

  const paths = new Set(published.map((p) => `/blog/${p.slug}`));
  const { md, dropped } = dropUnknownLinks(edited.body_md, a.research.sources, [brand.app_store_url]);
  // A link to an article that doesn't exist would be a dead end.
  const body = md.replace(/\[([^\]\n]+)\]\((\/blog\/[^()\s]*)\)/g, (whole, text: string, path: string) => (paths.has(path.replace(/[#?].*$/, "")) ? whole : text));
  const checks: BlogCheck[] = [
    ...edited.open_points.slice(0, 12).map((message): BlogCheck => ({ level: "warn", message: message.trim().slice(0, 500) })),
    ...(dropped.length ? [{ level: "warn" as const, message: `Removed ${dropped.length} link${dropped.length === 1 ? "" : "s"} that the research never found: ${dropped.slice(0, 5).join(", ")}` }] : []),
  ];
  must(
    await db
      .from("blog_articles")
      .update({
        status: "review",
        title: edited.title.trim().slice(0, 200) || a.title,
        // An address that has been public stays.
        slug: a.published_at && a.slug ? a.slug : freeSlug(edited.slug || edited.title, others.filter((o) => o.id !== a.id).map((o) => o.slug)),
        description: edited.description.trim(),
        body_md: body.trim(),
        sources: usedSources(body, a.research.sources),
        checks,
        rewrite_note: null,
        last_error: null,
      })
      .eq("id", a.id)
      .eq("status", "writing")
      .select("id"),
    "save article",
  );
  await audit(db, { owner_id: brand.owner_id, action: "blog_article_written", entity: "blog_article", entity_id: a.id });
  return { type: "done" };
}

// ---------------------------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------------------------

export async function handleRunBlog(deps: BlogDeps): Promise<{ started: number; skipped: number }> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const all = must(await db.from("blog_settings").select("*, brands(owner_id)").eq("active", true).returns<(BlogSettings & { brands: { owner_id: string } })[]>(), "blog_settings") ?? [];
  let started = 0;
  let skipped = 0;
  for (const s of all) {
    const due = blogDueDate(s, now);
    if (!due) continue;
    // Claim the day first, so overlapping runs can't start two articles.
    const claimed = must(
      await db.from("blog_settings").update({ last_run_on: due, last_error: null }).eq("brand_id", s.brand_id).or(`last_run_on.is.null,last_run_on.lt.${due}`).select("brand_id").maybeSingle(),
      "claim run",
    );
    if (!claimed) continue;

    const rows = must(await db.from("blog_articles").select("status").eq("brand_id", s.brand_id).in("status", ["idea", "writing", "review"]).returns<{ status: string }[]>(), "articles") ?? [];
    const waiting = rows.filter((r) => r.status !== "idea").length;
    const ideas = rows.length - waiting;
    if (waiting >= BLOG_MAX_WAITING) {
      skipped++;
      await db.from("blog_settings").update({ last_error: `Skipped ${due}: ${waiting} articles are still waiting for you.` }).eq("brand_id", s.brand_id);
      continue;
    }
    const idea = await bestIdea(db, s.brand_id);
    const writing = idea ? await startArticle(db, idea.id, s.brands.owner_id) : false;
    if (ideas - (writing ? 1 : 0) < BLOG_MIN_IDEAS) {
      await db.from("blog_settings").update({ finding_topics: true }).eq("brand_id", s.brand_id);
      await enqueue(db, { owner_id: s.brands.owner_id, type: "blog_find_topics", payload: { brand_id: s.brand_id, then_write: !writing }, dedupe_key: `blog-topics:${s.brand_id}` });
    }
    started++;
  }
  return { started, skipped };
}

/** Called when a blog job has exhausted its retries. */
export async function markBlogJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type === "blog_find_topics" && typeof payload.brand_id === "string") {
    await db.from("blog_settings").update({ finding_topics: false, last_error: `Couldn't find topics: ${message}` }).eq("brand_id", payload.brand_id);
  }
  if (type === "blog_write_article" && typeof payload.article_id === "string") {
    // Back to the version the owner had, or to the list of ideas.
    const { data: a } = await db.from("blog_articles").select("body_md, slug, description").eq("id", payload.article_id).maybeSingle<Pick<BlogArticle, "body_md" | "slug" | "description">>();
    const status = a?.body_md && a.slug && a.description ? "review" : "idea";
    await db.from("blog_articles").update({ status, last_error: `Couldn't write it: ${message}` }).eq("id", payload.article_id).eq("status", "writing");
  }
}
