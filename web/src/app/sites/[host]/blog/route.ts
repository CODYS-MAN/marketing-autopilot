import { blogIndexPage } from "@ma/core";
import { HOST, notFoundPage, publicResponse, publishedArticles } from "@/lib/blog-public";

/** https://<host>/blog, which the website rewrites here. */
export async function GET(_request: Request, ctx: RouteContext<"/sites/[host]/blog">) {
  const { host } = await ctx.params;
  const found = HOST.test(host) ? await publishedArticles(host) : null;
  if (!found) return notFoundPage(host);
  return publicResponse(blogIndexPage(found.site, found.articles), "text/html");
}
