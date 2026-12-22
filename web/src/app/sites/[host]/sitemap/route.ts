import { blogSitemap } from "@ma/core";
import { HOST, publicResponse, publishedArticles } from "@/lib/blog-public";

/**
 * https://<host>/sitemap.xml: the website's own pages and every published article. The folder isn't
 * called sitemap.xml because Next.js would then build it once, without later articles.
 */
export async function GET(_request: Request, ctx: RouteContext<"/sites/[host]/sitemap">) {
  const { host } = await ctx.params;
  if (!HOST.test(host)) return publicResponse("Not found", "text/plain", 404);
  const found = await publishedArticles(host);
  return publicResponse(blogSitemap(host.toLowerCase(), ["/", "/privacy", "/terms"], found?.articles ?? []), "application/xml");
}
