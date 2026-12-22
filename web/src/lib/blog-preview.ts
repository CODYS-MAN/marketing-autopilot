import { type BlogArticle, blogArticlePage, type BlogSettings } from "@ma/core";

type Site = Pick<BlogSettings, "site_host" | "author" | "tagline">;

/** The article as it would look on the website, marked as a preview. */
export function blogPreviewHtml(brand: { name: string; app_store_url: string | null }, s: Site | null, a: BlogArticle & { slug: string }): string {
  return blogArticlePage(
    { host: s?.site_host ?? "example.com", brandName: brand.name, author: s?.author || brand.name, tagline: s?.tagline ?? "", appStoreUrl: brand.app_store_url },
    a,
    [],
    true,
  );
}
