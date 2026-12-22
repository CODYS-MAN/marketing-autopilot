import type { BlogArticle, BlogSettings } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { blogPreviewHtml } from "@/lib/blog-preview";

/** The article as it would look on the website, for signed-in members only. */
export async function GET(_request: Request, ctx: RouteContext<"/blog/[id]/preview">) {
  const { id } = await ctx.params;
  const { supabase, brand } = await requireBrand();
  const { data: a } = await supabase.from("blog_articles").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<BlogArticle>();
  if (!a?.slug) return new Response("Not found", { status: 404 });
  const { data: s } = await supabase.from("blog_settings").select("site_host, author, tagline").eq("brand_id", brand.id).maybeSingle<Pick<BlogSettings, "site_host" | "author" | "tagline">>();
  return new Response(blogPreviewHtml(brand, s, { ...a, slug: a.slug }), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "content-security-policy": "script-src 'none'; object-src 'none'; base-uri 'none'",
      "x-robots-tag": "noindex",
      "x-content-type-options": "nosniff",
    },
  });
}
