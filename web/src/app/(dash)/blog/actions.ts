"use server";
import { BLOG_INTENTS, type BlogArticle, blogChecks, type BlogIntent, type BlogSource, isValidTimeZone, markdownLinks, slugify, usedSources } from "@ma/core";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };
type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ok = await fn(await requireBrand());
    refresh();
    return { ok };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

const Id = z.string().uuid();

async function audit(ctx: Ctx, action: string, id: string, data: Record<string, unknown> = {}) {
  await ctx.supabase.from("audit_log").insert({ action, entity: "blog_article", entity_id: id, data });
}

async function requireSettings(ctx: Ctx) {
  const { data } = await ctx.supabase.from("blog_settings").select("brand_id").eq("brand_id", ctx.brand.id).maybeSingle();
  if (!data) throw new Error("Save the blog settings first (Blog → Settings).");
}

async function enqueue(ctx: Ctx, type: "blog_find_topics" | "blog_write_article", payload: Record<string, unknown>, key: string) {
  const { error } = await ctx.supabase.from("jobs").insert({ type, payload, dedupe_key: key, max_attempts: 3 });
  // Already queued or running: that job does the work.
  if (error && !error.message.includes("duplicate key")) throw new Error(error.message);
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const Settings = z.object({
  site_host: z
    .string()
    .transform((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .refine((s) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) && s.includes("."), "Enter the website as a domain, e.g. flashblock.app"),
  author: z.string().trim().max(120),
  tagline: z.string().trim().max(200),
  directions: z.string().trim().max(6000),
  run_days: z.array(z.coerce.number().int().min(0).max(6)),
  run_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter the time as HH:MM"),
  timezone: z.string().refine(isValidTimeZone, "Unknown timezone"),
  active: z.boolean(),
});

export async function saveSettings(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const s = Settings.parse({
      site_host: form.get("site_host") ?? "",
      author: form.get("author") ?? "",
      tagline: form.get("tagline") ?? "",
      directions: form.get("directions") ?? "",
      run_days: form.getAll("run_days"),
      run_time: form.get("run_time") ?? "",
      timezone: form.get("timezone") ?? "",
      active: form.get("active") === "on",
    });
    if (s.active && s.run_days.length === 0) throw new Error("Pick at least one day.");
    const { error } = await ctx.supabase.from("blog_settings").upsert({ brand_id: ctx.brand.id, ...s }, { onConflict: "brand_id" });
    if (error) throw new Error(error.message.includes("blog_settings_host_idx") ? "Another workspace already uses this website." : error.message);
    return "Saved";
  });
}

// ---------------------------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------------------------

export async function findTopics(): Promise<ActionResult> {
  return run(async (ctx) => {
    await requireSettings(ctx);
    const { error } = await ctx.supabase.from("blog_settings").update({ finding_topics: true }).eq("brand_id", ctx.brand.id);
    if (error) throw new Error(error.message);
    await enqueue(ctx, "blog_find_topics", { brand_id: ctx.brand.id }, `blog-topics:${ctx.brand.id}`);
    return "Searching. This takes a few minutes.";
  });
}

export async function addTopic(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const t = z
      .object({ title: z.string().trim().min(3, "Enter a topic").max(200), owner_notes: z.string().trim().max(6000), intent: z.enum(Object.keys(BLOG_INTENTS) as [BlogIntent, ...BlogIntent[]]) })
      .parse({ title: form.get("title") ?? "", owner_notes: form.get("owner_notes") ?? "", intent: form.get("intent") ?? "how_to" });
    const { error } = await ctx.supabase.from("blog_articles").insert({ brand_id: ctx.brand.id, ...t, query: t.title.slice(0, 200), reason: "Added by you.", priority: 5 });
    if (error) throw new Error(error.message);
    return "Added";
  });
}

export async function writeNow(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  await requireSettings(ctx);
  const { data } = await ctx.supabase
    .from("blog_articles")
    .update({ status: "writing", research: null, last_error: null })
    .eq("id", id)
    .eq("brand_id", ctx.brand.id)
    .eq("status", "idea")
    .select("id")
    .maybeSingle();
  if (data) await enqueue(ctx, "blog_write_article", { article_id: id }, `blog:${id}`);
  refresh();
}

/** Puts an article or topic aside, or brings it back. */
export async function setAside(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data: a } = await ctx.supabase.from("blog_articles").select("status, body_md").eq("id", id).eq("brand_id", ctx.brand.id).maybeSingle<Pick<BlogArticle, "status" | "body_md">>();
  if (!a) return;
  const status = a.status === "dismissed" ? (a.body_md ? "review" : "idea") : "dismissed";
  await ctx.supabase.from("blog_articles").update({ status }).eq("id", id).eq("status", a.status);
  await audit(ctx, status === "dismissed" ? "blog_article_dismissed" : "blog_article_restored", id);
  if (form.get("from") === "article") redirect("/blog");
  refresh();
}

// ---------------------------------------------------------------------------------------------
// The article
// ---------------------------------------------------------------------------------------------

const Text = z.object({
  title: z.string().trim().min(1, "Enter a title").max(200),
  slug: z.string().transform((s) => slugify(s)),
  description: z.string().trim().max(400),
  body_md: z.string().trim().max(60_000),
});

/** What the form says, plus the sources its links still point to. */
async function readArticle(ctx: Ctx, form: FormData) {
  const id = Id.parse(form.get("id"));
  const { data: a } = await ctx.supabase.from("blog_articles").select("*").eq("id", id).eq("brand_id", ctx.brand.id).maybeSingle<BlogArticle>();
  if (!a) throw new Error("This article no longer exists.");
  if (a.status !== "review" && a.status !== "published") throw new Error("This article can't be edited right now.");
  const text = Text.parse({
    title: form.get("title") ?? "",
    slug: a.published_at ? a.slug : (form.get("slug") ?? ""),
    description: form.get("description") ?? "",
    body_md: form.get("body_md") ?? "",
  });
  // Links a person adds become sources too.
  const known: BlogSource[] = [...(a.research?.sources ?? []), ...a.sources];
  const added = markdownLinks(text.body_md)
    .filter((l) => /^https?:/i.test(l.url) && l.url !== ctx.brand.app_store_url)
    .map((l) => ({ title: l.text, url: l.url }));
  return { a, patch: { ...text, sources: usedSources(text.body_md, [...added, ...known]) } };
}

async function assertPublishable(ctx: Ctx, a: BlogArticle, patch: Pick<BlogArticle, "title" | "slug" | "description" | "body_md">) {
  const blocking = blogChecks({ ...patch, intent: a.intent }, ctx.brand).filter((c) => c.level === "block");
  if (blocking.length) throw new Error(blocking.map((c) => c.message).join(" "));
}

const slugError = (m: string) => (m.includes("blog_articles_slug_idx") ? "Another article already uses this web address." : m);

export async function saveArticle(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const { a, patch } = await readArticle(ctx, form);
    // A published article changes on the website as soon as it's saved.
    if (a.status === "published") await assertPublishable(ctx, a, patch);
    const { data, error } = await ctx.supabase.from("blog_articles").update(patch).eq("id", a.id).eq("status", a.status).select("id").maybeSingle();
    if (error) throw new Error(slugError(error.message));
    if (!data) throw new Error("The article changed in the meantime. Reload the page.");
    if (a.status === "published") await audit(ctx, "blog_article_updated_live", a.id);
    return a.status === "published" ? "Saved. The website shows the change within a few minutes." : "Saved";
  });
}

/** Publishes exactly the text in the form. */
export async function publishArticle(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const { a, patch } = await readArticle(ctx, form);
    if (a.status !== "review") throw new Error("This article is already published.");
    await requireSettings(ctx);
    await assertPublishable(ctx, a, patch);
    const { data, error } = await ctx.supabase.from("blog_articles").update({ ...patch, status: "published", last_error: null }).eq("id", a.id).eq("status", "review").select("id").maybeSingle();
    if (error) throw new Error(slugError(error.message));
    if (!data) throw new Error("The article changed in the meantime. Reload the page.");
    await audit(ctx, "blog_article_published", a.id, { slug: patch.slug });
    return "Published. It appears on the website within a few minutes.";
  });
}

export async function unpublishArticle(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data } = await ctx.supabase.from("blog_articles").update({ status: "review" }).eq("id", id).eq("brand_id", ctx.brand.id).eq("status", "published").select("id").maybeSingle();
  if (data) await audit(ctx, "blog_article_unpublished", id);
  refresh();
}

export async function rewriteArticle(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const note = z.string().trim().min(3, "Say what should change").max(4000).parse(form.get("rewrite_note") ?? "");
    const patch: Record<string, unknown> = { status: "writing", rewrite_note: note, last_error: null };
    if (form.get("research_again") === "on") patch.research = null;
    const { data, error } = await ctx.supabase.from("blog_articles").update(patch).eq("id", id).eq("brand_id", ctx.brand.id).eq("status", "review").select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Only an article that's waiting for approval can be rewritten.");
    await enqueue(ctx, "blog_write_article", { article_id: id }, `blog:${id}`);
    return "Rewriting";
  });
}

/** Your own experience or examples for a topic that hasn't been written yet. */
export async function saveNotes(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const owner_notes = z.string().trim().max(6000).parse(form.get("owner_notes") ?? "");
    const priority = z.coerce.number().int().min(1).max(5).parse(form.get("priority"));
    const { error } = await ctx.supabase.from("blog_articles").update({ owner_notes, priority }).eq("id", id).eq("brand_id", ctx.brand.id).eq("status", "idea");
    if (error) throw new Error(error.message);
    return "Saved";
  });
}
