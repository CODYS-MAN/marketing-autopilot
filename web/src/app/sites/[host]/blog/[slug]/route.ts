import { blogArticlePage } from "@ma/core";
import { HOST, notFoundPage, publicResponse, publishedArticles } from "@/lib/blog-public";

/** https://<host>/blog/<slug>, which the website rewrites here. */
export async function GET(_request: Request, ctx: RouteContext<"/sites/[host]/blog/[slug]">) {
  const { host, slug } = await ctx.params;
  if (!HOST.test(host)) return notFoundPage(host);
  const [found, all] = await Promise.all([publishedArticles(host, slug), publishedArticles(host)]);
  const article = found?.articles[0];
  if (!found || !article) return notFoundPage(host);
  return publicResponse(blogArticlePage(found.site, article, (all?.articles ?? []).filter((a) => a.slug !== slug).slice(0, 3)), "text/html");
}
