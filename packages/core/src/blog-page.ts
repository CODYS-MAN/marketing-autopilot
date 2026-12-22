import { type BlogSource, plainText, safeHref, slugify } from "./blog";

/**
 * The public blog pages, as plain HTML strings: no framework, so the page is one small file. Everything
 * that comes from an article is escaped here; Markdown is rendered by the small converter below, which
 * only ever emits its own tags.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// ---------------------------------------------------------------------------------------------
// Markdown → HTML
// ---------------------------------------------------------------------------------------------

const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\*\*(\S(?:[^\n]*?\S)?)\*\*|(?<![\w*])\*(\S(?:[^*\n]*?\S)?)\*(?![\w*])|(?<!\w)_(\S(?:[^_\n]*?\S)?)_(?!\w)/;

function inline(text: string): string {
  const m = INLINE.exec(text);
  if (!m) return esc(text);
  const before = esc(text.slice(0, m.index));
  const after = inline(text.slice(m.index + m[0].length));
  let mid: string;
  if (m[1] !== undefined) mid = `<code>${esc(m[1])}</code>`;
  else if (m[2] !== undefined) {
    const href = safeHref(m[3] ?? "");
    const label = inline(m[2]);
    mid = href ? `<a href="${esc(href)}"${/^https?:/.test(href) ? ' rel="noopener"' : ""}>${label}</a>` : label;
  } else if (m[4] !== undefined) mid = `<strong>${inline(m[4])}</strong>`;
  else mid = `<em>${inline((m[5] ?? m[6])!)}</em>`;
  return before + mid + after;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

const isTableRule = (line: string | undefined) => !!line && line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const BULLET = /^\s*[-*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const startsBlock = (line: string) => BULLET.test(line) || NUMBER.test(line) || HEADING.test(line) || /^\s*>/.test(line) || /^\s*(?:-{3,}|\*{3,})\s*$/.test(line);

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const ids = new Set<string>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      // The page's own <h1> is the title.
      const level = Math.min(Math.max(h[1]!.length, 2), 4);
      const base = slugify(plainText(h[2]!)) || "section";
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      out.push(`<h${level} id="${id}">${inline(h[2]!)}</h${level}>`);
      i++;
    } else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      out.push("<hr>");
      i++;
    } else if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quote.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
    } else if (line.includes("|") && isTableRule(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      const tr = (r: string[], tag: "th" | "td") => `<tr>${head.map((_, c) => `<${tag}>${inline(r[c] ?? "")}</${tag}>`).join("")}</tr>`;
      out.push(`<div class="table"><table><thead>${tr(head, "th")}</thead><tbody>${rows.map((r) => tr(r, "td")).join("")}</tbody></table></div>`);
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const marker = BULLET.test(line) ? BULLET : NUMBER;
      const tag = marker === BULLET ? "ul" : "ol";
      const items: string[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        if (marker.test(l)) items.push(l.replace(marker, ""));
        else if (l.trim() && /^\s{2,}/.test(l) && !startsBlock(l.trim())) items[items.length - 1] += ` ${l.trim()}`;
        // A blank line between items keeps the list going.
        else if (!l.trim() && marker.test(lines[i + 1] ?? "")) {
          i++;
          continue;
        } else break;
        i++;
      }
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
    } else {
      const para = [line.trim()];
      i++;
      while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!) && !isTableRule(lines[i + 1])) para.push(lines[i++]!.trim());
      out.push(`<p>${inline(para.join(" "))}</p>`);
    }
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

export interface BlogSite {
  host: string;
  brandName: string;
  author: string;
  /** One line about the product. */
  tagline: string;
  appStoreUrl: string | null;
}

export interface BlogPageArticle {
  slug: string;
  title: string;
  description: string;
  body_md: string;
  sources: BlogSource[];
  published_at: string | null;
  revised_at: string | null;
}

export type BlogListItem = Pick<BlogPageArticle, "slug" | "title" | "description" | "published_at" | "revised_at">;

const CSS = `body{margin:0;background:#F8F6F5;color:#3B3533;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Helvetica Neue',sans-serif;-webkit-font-smoothing:antialiased;font-size:17px;line-height:1.6}
a{color:#3B3533}a:hover{color:#C4530F}
header{padding:20px 20px 0;display:flex;justify-content:center}
nav{width:100%;max-width:760px;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 8px 8px 12px;background:#fff;border-radius:999px;box-shadow:0 2px 14px rgba(60,40,30,.07);box-sizing:border-box}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none;font-weight:700;font-size:21px;letter-spacing:-.01em}
.brand img{width:40px;height:40px;display:block}
.links{display:flex;align-items:center;gap:4px}
.plain{display:inline-flex;height:44px;align-items:center;padding:0 14px;text-decoration:none;font-weight:500;font-size:16px}
.pill{display:inline-flex;height:44px;align-items:center;padding:0 18px;border-radius:22px;background:#111;color:#fff;text-decoration:none;font-weight:600;font-size:15px;white-space:nowrap}
.pill:hover{color:#fff;background:#3B3533}
main{max-width:760px;margin:0 auto;padding:56px 20px 24px;box-sizing:border-box}
article,.card{background:#fff;border-radius:32px;padding:48px clamp(20px,5vw,56px);box-shadow:0 2px 14px rgba(60,40,30,.05)}
h1{margin:0 0 12px;font-size:clamp(32px,6vw,46px);line-height:1.08;letter-spacing:-.03em;color:#1F1B1A;text-wrap:balance}
.meta{margin:0 0 28px;color:#6A6360;font-size:15px}
h2{margin:40px 0 10px;font-size:25px;line-height:1.25;letter-spacing:-.015em;color:#1F1B1A;scroll-margin-top:20px}
h3{margin:26px 0 6px;font-size:19px;line-height:1.35;color:#1F1B1A;scroll-margin-top:20px}
h4{margin:20px 0 6px;font-size:17px;color:#1F1B1A}
p{margin:0 0 16px}ul,ol{margin:0 0 16px;padding-left:24px}li{margin:0 0 8px}
article a{text-decoration-color:#F97E34;text-underline-offset:3px;overflow-wrap:anywhere}
blockquote{margin:0 0 16px;padding:14px 20px;background:#FDEBE0;border-radius:18px}blockquote p:last-child{margin:0}
code{background:#F3EFED;border-radius:6px;padding:1px 6px;font-size:.92em}
hr{border:0;border-top:1px solid #EAE4E1;margin:32px 0}
.table{overflow-x:auto;margin:0 0 20px}table{border-collapse:collapse;width:100%;font-size:15.5px;line-height:1.45}
th,td{text-align:left;vertical-align:top;padding:10px 12px 10px 0;border-bottom:1px solid #EAE4E1;min-width:110px}th{color:#1F1B1A}
.sources{margin-top:36px;padding-top:20px;border-top:1px solid #EAE4E1;font-size:15px;color:#6A6360}.sources h2{margin:0 0 8px;font-size:17px}.sources li{margin:0 0 4px}.sources a{color:#6A6360}
.cta{margin-top:24px;background:#FDEBE0;border-radius:32px;padding:32px clamp(20px,5vw,56px);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px}
.cta strong{display:block;font-size:20px;color:#1F1B1A}.cta p{margin:0}
.more{margin-top:40px}.more h2{margin:0 0 12px;font-size:20px}
.list{list-style:none;padding:0;margin:0}.list li{margin:0 0 14px}
.item{display:block;background:#fff;border-radius:24px;padding:24px 28px;text-decoration:none;box-shadow:0 2px 14px rgba(60,40,30,.05)}
.item strong{display:block;font-size:20px;line-height:1.3;color:#1F1B1A}.item:hover strong{color:#C4530F}.item span{display:block;margin-top:6px;color:#6A6360;font-size:15.5px}
footer{max-width:760px;margin:0 auto;padding:24px 20px 48px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;font-size:14px;color:#6A6360;box-sizing:border-box}
footer a{color:#6A6360}footer div{display:flex;gap:20px;flex-wrap:wrap}
@media (max-width:480px){.links .plain{display:none}}`;

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
/** Safe inside <script type="application/ld+json">. */
const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

const appId = (url: string | null) => /\/id(\d{6,})/.exec(url ?? "")?.[1] ?? null;

function shell(site: BlogSite, o: { path: string; title: string; description: string; type: "article" | "website"; head?: string; body: string; place: string; preview?: boolean }): string {
  const origin = `https://${site.host}`;
  const store = site.appStoreUrl ? safeHref(site.appStoreUrl) : null;
  const id = appId(store);
  const get = store
    ? `<a class="pill" href="${esc(store)}" data-track="website_app_store_click" data-place="${esc(o.place)}">Get the app</a>`
    : `<a class="pill" href="${origin}/">Get the app</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
${o.preview ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${origin}${o.path}">`}
<meta property="og:type" content="${o.type}">
<meta property="og:site_name" content="${esc(site.brandName)}">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${origin}${o.path}">
<meta property="og:image" content="${origin}/logo.png">
<meta name="twitter:card" content="summary">
${id ? `<meta name="apple-itunes-app" content="app-id=${id}">\n` : ""}<link rel="icon" href="${origin}/logo.png">
${o.head ?? ""}<style>
${CSS}
</style>
${o.preview ? "" : '<script src="/analytics.js" defer></script>\n<script src="/recording.js" defer></script>\n'}</head>
<body>
<header><nav aria-label="Main">
  <a class="brand" href="${origin}/"><img src="${origin}/logo.png" alt="" width="40" height="40">${esc(site.brandName)}</a>
  <div class="links"><a class="plain" href="${origin}/blog">Blog</a>${get}</div>
</nav></header>
<main>
${o.body}
</main>
<footer>
  <span>© ${new Date().getUTCFullYear()} ${esc(site.brandName)}</span>
  <div><a href="${origin}/blog">Blog</a><a href="${origin}/privacy">Privacy</a><a href="${origin}/terms">Terms</a><a href="#" data-recording-settings hidden>Recording settings</a></div>
</footer>
</body>
</html>
`;
}

function listItems(site: BlogSite, items: BlogListItem[]): string {
  return `<ul class="list">${items
    .map((a) => `<li><a class="item" href="https://${site.host}/blog/${esc(a.slug)}"><strong>${esc(a.title)}</strong><span>${esc(a.description)}</span></a></li>`)
    .join("")}</ul>`;
}

export function blogArticlePage(site: BlogSite, a: BlogPageArticle, more: BlogListItem[] = [], preview = false): string {
  const origin = `https://${site.host}`;
  const path = `/blog/${a.slug}`;
  const published = a.published_at ?? new Date().toISOString();
  const revised = a.revised_at ?? published;
  const updatedLater = day(revised) !== day(published);
  const store = site.appStoreUrl ? safeHref(site.appStoreUrl) : null;
  const ld = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: a.title,
    description: a.description,
    datePublished: published,
    dateModified: revised,
    mainEntityOfPage: `${origin}${path}`,
    image: `${origin}/logo.png`,
    author: { "@type": "Organization", name: site.author, url: `${origin}/` },
    publisher: { "@type": "Organization", name: site.brandName, url: `${origin}/`, logo: { "@type": "ImageObject", url: `${origin}/logo.png` } },
  };
  const sources = a.sources.filter((s) => /^https?:/.test(safeHref(s.url) ?? ""));
  const body = `<article>
<h1>${esc(a.title)}</h1>
<p class="meta">By ${esc(site.author)} · <time datetime="${esc(published)}">${day(published)}</time>${updatedLater ? ` · Updated <time datetime="${esc(revised)}">${day(revised)}</time>` : ""}</p>
${renderMarkdown(a.body_md)}
${sources.length ? `<section class="sources"><h2>Sources</h2><ul>${sources.map((s) => `<li><a href="${esc(safeHref(s.url)!)}" rel="noopener">${esc(s.title || s.url)}</a></li>`).join("")}</ul></section>\n` : ""}</article>
${
  store
    ? `<aside class="cta"><p><strong>${esc(site.brandName)}</strong>${esc(site.tagline)}</p><a class="pill" href="${esc(store)}" data-track="website_app_store_click" data-place="blog:${esc(a.slug)}">See it in the App Store</a></aside>\n`
    : ""
}${more.length ? `<section class="more"><h2>More from the blog</h2>${listItems(site, more)}</section>` : ""}`;
  return shell(site, {
    path,
    title: `${a.title} · ${site.brandName}`,
    description: a.description,
    type: "article",
    head: `<script type="application/ld+json">${json(ld)}</script>\n`,
    body,
    place: `blog-nav:${a.slug}`,
    preview,
  });
}

export function blogIndexPage(site: BlogSite, items: BlogListItem[]): string {
  const description = `Articles from the makers of ${site.brandName}.${site.tagline ? ` ${site.tagline}` : ""}`;
  return shell(site, {
    path: "/blog",
    title: `Blog · ${site.brandName}`,
    description,
    type: "website",
    body: `<h1>Blog</h1>\n<p class="meta">${esc(description)}</p>\n${items.length ? listItems(site, items) : '<div class="card"><p>The first article is on its way.</p></div>'}`,
    place: "blog-nav:index",
  });
}

/** `pages` are the website's own pages, e.g. ["/", "/privacy"]. */
export function blogSitemap(host: string, pages: string[], items: BlogListItem[]): string {
  const url = (path: string, mod?: string | null) => `<url><loc>${esc(`https://${host}${path}`)}</loc>${mod ? `<lastmod>${new Date(mod).toISOString().slice(0, 10)}</lastmod>` : ""}</url>`;
  const newest = items.map((a) => a.revised_at ?? a.published_at).filter((d): d is string => !!d).sort().at(-1);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...pages.map((p) => url(p)), ...(items.length ? [url("/blog", newest)] : []), ...items.map((a) => url(`/blog/${a.slug}`, a.revised_at ?? a.published_at))].join("\n")}
</urlset>
`;
}
