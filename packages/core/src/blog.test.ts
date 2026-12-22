import { describe, expect, it } from "vitest";
import { blogChecks, blogDueDate, dropUnknownLinks, freeSlug, isSameTopic, plainText, safeHref, slugify, usedSources, wordCount } from "./blog";
import { blogArticlePage, blogIndexPage, blogSitemap, type BlogPageArticle, type BlogSite, renderMarkdown } from "./blog-page";

const site: BlogSite = { host: "flashblock.app", brandName: "Flashblock", author: "Flashblock", tagline: "Cards first, apps later.", appStoreUrl: "https://apps.apple.com/us/app/flashblock/id6819303241" };
const article: BlogPageArticle = {
  slug: "lock-apps-until-you-study",
  title: "How to lock apps until you study",
  description: "Three ways to do it on an iPhone.",
  body_md: "Text with a [source](https://support.apple.com/x).",
  sources: [{ title: "Apple Support", url: "https://support.apple.com/x" }],
  published_at: "2026-12-23T09:00:00Z",
  revised_at: "2026-12-23T09:00:00Z",
};

describe("blogDueDate", () => {
  const s = { active: true, run_days: [2], run_time: "09:00", timezone: "Europe/Warsaw", last_run_on: null };
  // 2026-12-22 is a Tuesday; Warsaw is UTC+1.
  it("is due once, on the day, after the time, in the blog's own time zone", () => {
    expect(blogDueDate(s, new Date("2026-12-22T07:59:00Z"))).toBeNull();
    expect(blogDueDate(s, new Date("2026-12-22T08:00:00Z"))).toBe("2026-12-22");
    expect(blogDueDate({ ...s, last_run_on: "2026-12-22" }, new Date("2026-12-22T10:00:00Z"))).toBeNull();
    expect(blogDueDate(s, new Date("2026-12-23T10:00:00Z"))).toBeNull();
  });
  it("never runs when paused or without days", () => {
    expect(blogDueDate({ ...s, active: false }, new Date("2026-12-22T10:00:00Z"))).toBeNull();
    expect(blogDueDate({ ...s, run_days: [] }, new Date("2026-12-22T10:00:00Z"))).toBeNull();
  });
});

describe("slugs and topics", () => {
  it("makes web addresses", () => {
    expect(slugify("How to Lock Apps Until You've Studied (iPhone, 2026)")).toBe("how-to-lock-apps-until-youve-studied-iphone-2026");
    expect(slugify("Łódź & Straße")).toBe("lodz-strasse");
    expect(slugify("x".repeat(79) + " yy")).toHaveLength(79);
    expect(freeSlug("Same title", ["same-title", "same-title-2"])).toBe("same-title-3");
    expect(freeSlug("!!!", [])).toBe("article");
  });
  it("spots the same topic in other words", () => {
    expect(isSameTopic("How to lock apps until you study", "Lock apps until you study")).toBe(true);
    expect(isSameTopic("apps that lock your phone until you study", "app that locks your phone until you study")).toBe(true);
    expect(isSameTopic("Flashblock vs AnkiLock", "Flashblock vs Study Guard")).toBe(false);
  });
});

describe("links", () => {
  it("only allows web, site and mail links", () => {
    expect(safeHref("https://a.co/b")).toBe("https://a.co/b");
    expect(safeHref("/blog/x")).toBe("/blog/x");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "//evil.co", "vbscript:x", "nonsense"]) expect(safeHref(bad)).toBeNull();
  });
  it("drops links the research never returned, keeping their text", () => {
    const sources = [{ title: "A", url: "https://www.a.co/page/" }];
    const r = dropUnknownLinks("See [A](https://a.co/page), [made up](https://a.co/other), [ours](/blog/x) and [store](https://apps.apple.com/app/id1).", sources, ["https://apps.apple.com/app/id1"]);
    expect(r.md).toBe("See [A](https://a.co/page), made up, [ours](/blog/x) and [store](https://apps.apple.com/app/id1).");
    expect(r.dropped).toEqual(["https://a.co/other"]);
    expect(usedSources(r.md, sources)).toEqual(sources);
  });
  it("tells pages apart by their parameters, but not by language or tracking", () => {
    const play = (id: string, rest = "") => `https://play.google.com/store/apps/details?id=${id}${rest}`;
    const sources = [{ title: "A", url: play("co.a", "&hl=en_IE") }, { title: "B", url: play("co.b") }];
    const r = dropUnknownLinks(`[a](${play("co.a", "&utm_source=x")}) [b](${play("co.b")}) [c](${play("co.c")})`, sources);
    expect(r.dropped).toEqual([play("co.c")]);
    expect(usedSources(r.md, sources).map((s) => s.title)).toEqual(["A", "B"]);
  });
  it("handles brackets inside addresses", () => {
    expect(renderMarkdown("[wiki](https://en.wikipedia.org/wiki/Anki_(software)) end")).toContain('href="https://en.wikipedia.org/wiki/Anki_(software)"');
  });
});

describe("blogChecks", () => {
  const brand = { name: "Flashblock", banned_claims: ["guaranteed results"] };
  const words = "word ".repeat(600);
  const ok = { title: "A title", slug: "a-title", description: "d".repeat(100), body_md: words, intent: "how_to" as const };
  const levels = (c: ReturnType<typeof blogChecks>, level: string) => c.filter((x) => x.level === level).map((x) => x.message);

  it("passes a sound article", () => expect(blogChecks(ok, brand)).toEqual([]));
  it("blocks banned claims, broken links and missing parts", () => {
    expect(levels(blogChecks({ ...ok, body_md: `${words} You get guaranteed results.` }, brand), "block")).toHaveLength(1);
    expect(levels(blogChecks({ ...ok, body_md: `${words} [x](javascript:alert(1))` }, brand), "block")).toHaveLength(1);
    expect(levels(blogChecks({ ...ok, title: " ", slug: "Bad Slug", description: "", body_md: "" }, brand), "block")).toHaveLength(4);
  });
  it("warns about our own price, not about other apps' prices", () => {
    expect(levels(blogChecks({ ...ok, body_md: `${words}. Flashblock costs $8.99 a month.` }, brand), "warn")[0]).toMatch(/price/);
    expect(blogChecks({ ...ok, body_md: `${words}. AnkiLock costs $4.99. Flashblock has a trial.` }, brand)).toEqual([]);
  });
  it("warns when a comparison hides who made it", () => {
    expect(levels(blogChecks({ ...ok, intent: "comparison" }, brand), "warn")[0]).toMatch(/you make Flashblock/);
    expect(blogChecks({ ...ok, intent: "comparison", body_md: `We make Flashblock, so weigh this accordingly. ${words}` }, brand)).toEqual([]);
  });
  it("warns about a near-duplicate", () => {
    expect(levels(blogChecks(ok, brand, [{ title: "The title", query: "" }]), "warn")).toHaveLength(1);
  });
});

describe("renderMarkdown", () => {
  it("renders the blocks an article uses", () => {
    const html = renderMarkdown("# Top\n\nHello **bold** and *soft* `code`.\nSame paragraph.\n\n## Part\n\n- one\n- two\n  more\n\n1. a\n2. b\n\n| App | Price |\n| --- | :---: |\n| X | $1 |\n\n> quoted\n\n## Part");
    expect(html).toContain('<h2 id="top">Top</h2>');
    expect(html).toContain("<p>Hello <strong>bold</strong> and <em>soft</em> <code>code</code>. Same paragraph.</p>");
    expect(html).toContain("<ul><li>one</li><li>two more</li></ul>");
    expect(html).toContain("<ol><li>a</li><li>b</li></ol>");
    expect(html).toContain("<th>App</th><th>Price</th>");
    expect(html).toContain("<td>X</td><td>$1</td>");
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(html).toContain('<h2 id="part-2">Part</h2>');
  });
  it("escapes HTML everywhere", () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n## <img src=x onerror=alert(1)>\n\n- <b>x</b>\n\n| <i>a</i> |\n| --- |\n| <u>b</u> |\n\n[<s>t</s>](https://a.co/"onmouseover="x)\n\n[bad](javascript:alert(1)) `<em>`');
    expect(html).not.toMatch(/<(script|img|b|i|u|s)[\s>]/);
    expect(html).not.toMatch(/javascript:/);
    expect(html).not.toMatch(/"onmouseover/);
  });
  it("leaves snake_case, stray stars and lone pipes alone", () => {
    expect(renderMarkdown("use snake_case_name and 2 * 3 * 4 | done")).toBe("<p>use snake_case_name and 2 * 3 * 4 | done</p>");
  });
  it("can't be made to hang", () => {
    const t = Date.now();
    renderMarkdown("**a".repeat(3000) + "\n" + "[".repeat(5000) + "\n" + "*a ".repeat(3000) + "\n" + "|".repeat(5000));
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("pages", () => {
  it("builds an article page search engines can read", () => {
    const html = blogArticlePage(site, article, [{ slug: "other", title: "Other", description: "D", published_at: null, revised_at: null }]);
    expect(html).toContain('<link rel="canonical" href="https://flashblock.app/blog/lock-apps-until-you-study">');
    expect(html).toContain('<meta name="apple-itunes-app" content="app-id=6819303241">');
    expect(html).toContain('data-track="website_app_store_click" data-place="blog:lock-apps-until-you-study"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("https://flashblock.app/blog/other");
    const ld = JSON.parse(/ld\+json">(.*?)<\/script>/.exec(html)![1]!);
    expect(ld).toMatchObject({ "@type": "BlogPosting", datePublished: article.published_at });
    expect(html).not.toContain("Updated");
  });
  it("keeps hostile text out of the head and the structured data", () => {
    const html = blogArticlePage(site, { ...article, title: '</script><script>alert(1)</script>"', description: '"><img src=x>', sources: [{ title: "<b>", url: "javascript:alert(1)" }] });
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("javascript:");
  });
  it("previews without tracking or a public address", () => {
    const html = blogArticlePage(site, article, [], true);
    expect(html).toContain("noindex");
    expect(html).not.toContain("analytics.js");
    expect(html).not.toContain("canonical");
  });
  it("builds the index and the sitemap", () => {
    expect(blogIndexPage(site, [])).toContain("first article is on its way");
    const xml = blogSitemap("flashblock.app", ["/", "/privacy"], [article]);
    expect(xml.match(/<loc>/g)).toHaveLength(4);
    expect(xml).toContain("<lastmod>2026-12-23</lastmod>");
  });
});

it("counts words without the Markdown", () => {
  expect(plainText("## Hi\n\n- **a** [b c](https://x.co)")).toMatch(/^Hi\n\n\s*a b c$/);
  expect(wordCount("## One two\n\n| a | b |\n|---|---|\n| c | d |")).toBe(6);
});
