import "server-only";
import type { BlogPageArticle, BlogSite } from "@ma/core";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "./env";

type PublicRow = BlogPageArticle & { author: string; tagline: string; brand_name: string; app_store_url: string | null };

/**
 * Published articles of a website. Uses the public key without a session: the database function only
 * ever returns published articles, so these routes can't leak a draft.
 */
export async function publishedArticles(host: string, slug?: string): Promise<{ site: BlogSite; articles: BlogPageArticle[] } | null> {
  const db = createClient(serverEnv.supabaseUrl(), serverEnv.supabasePublishableKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("blog_public_articles", { p_host: host, p_slug: slug ?? null });
  if (error) throw new Error(`blog_public_articles: ${error.message}`);
  const rows = (data ?? []) as PublicRow[];
  const first = rows[0];
  if (!first) return null;
  return { site: { host: host.toLowerCase(), brandName: first.brand_name, author: first.author, tagline: first.tagline, appStoreUrl: first.app_store_url }, articles: rows };
}

export const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;

/** Browsers revalidate; Netlify's edge keeps a copy for 5 minutes and serves it if the dashboard is down. */
export function publicResponse(body: string, type: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": `${type}; charset=utf-8`,
      "cache-control": "public, max-age=0, must-revalidate",
      ...(status === 200 ? { "netlify-cdn-cache-control": "public, max-age=300, stale-while-revalidate=86400" } : {}),
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
    },
  });
}

export function notFoundPage(host: string): Response {
  const home = HOST.test(host) ? `https://${host.toLowerCase()}/` : "/";
  return publicResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found</title></head><body style="margin:0;padding:96px 20px;text-align:center;background:#F8F6F5;color:#3B3533;font:17px/1.6 -apple-system,BlinkMacSystemFont,sans-serif"><h1>This page doesn’t exist</h1><p><a style="color:inherit" href="${home}">Go to the home page</a></p></body></html>`,
    "text/html",
    404,
  );
}
