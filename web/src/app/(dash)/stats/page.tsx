import { type AccountStats, countsAds, formatInAccountTz, isPromoted, type MediaItem, type PostStats, shownStats } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { LinkPending } from "@/components/link-pending";
import { Working } from "@/components/spinner";
import { requireBrand } from "@/lib/auth";
import { AudienceCard } from "./audience";
import { FormatsCard } from "./formats";
import { RefreshStatsButton } from "./refresh-button";

const METRICS = [
  { key: "views", label: "Views" },
  { key: "reach", label: "Reach" },
  { key: "likes", label: "Likes" },
  { key: "comments", label: "Comments" },
  { key: "shares", label: "Shares" },
  { key: "saves", label: "Saves" },
  { key: "avg_watch_ms", label: "Avg watch", hint: "Reels only: average time spent playing the reel" },
  { key: "skip_rate", label: "Skip rate", hint: "Reels only: share of plays skipped in the first 3 seconds (lower is better; an estimate by Instagram)" },
] as const satisfies readonly { key: keyof PostStats; label: string; hint?: string }[];
type Metric = (typeof METRICS)[number]["key"];
type SortKey = Metric | "published";
const SORT_KEYS: SortKey[] = [...METRICS.map((m) => m.key), "published"];
const PERIODS = [
  { key: "7", label: "7 days" },
  { key: "30", label: "30 days" },
  { key: "90", label: "90 days" },
  { key: "all", label: "All time" },
] as const;

type Post = {
  id: string;
  brief_id: string;
  account_id: string;
  locale: string;
  platform: string;
  kind: string;
  caption: string;
  permalink: string | null;
  published_at: string;
  media: MediaItem[];
  cover_path: string | null;
  briefs: {
    title: string;
    playbooks: { name: string } | null;
    pain_points: { description: string; audiences: { name: string } | null } | null;
  } | null;
};
type Supabase = Awaited<ReturnType<typeof requireBrand>>["supabase"];

/** Published posts of the period (and account), newest first. */
async function loadPosts(supabase: Supabase, period: string, account: string) {
  let q = supabase
    .from("variants")
    .select(
      "id, brief_id, account_id, locale, platform, kind, caption, permalink, published_at, media, cover_path, briefs(title, playbooks(name), pain_points(description, audiences(name)))",
    )
    .eq("status", "published");
  if (period !== "all") q = q.gte("published_at", new Date(Date.now() - Number(period) * 86_400_000).toISOString());
  if (account !== "all") q = q.eq("account_id", account);
  const { data } = await q.order("published_at", { ascending: false }).limit(500).returns<Post[]>();
  return data ?? [];
}

function ago(iso: string): string {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
/** A number the way its column shows it: 6709 ms → "6.7 s", a skip rate → "58%". */
function fmtMetric(key: Metric, n: number | null | undefined): string {
  if (n == null) return "—";
  if (key === "avg_watch_ms") return `${(n / 1000).toFixed(1)} s`;
  if (key === "skip_rate") return `${Math.round(n)}%`;
  return fmt(n);
}
const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);

export default async function StatsPage({ searchParams }: PageProps<"/stats">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const sort: SortKey = SORT_KEYS.includes(one(sp.sort) as SortKey) ? (one(sp.sort) as SortKey) : "views";
  const dir = one(sp.dir) === "asc" ? "asc" : "desc";
  const period = PERIODS.some((p) => p.key === one(sp.period)) ? one(sp.period)! : "30";
  const account = one(sp.account) ?? "all";

  const { supabase } = await requireBrand();
  const { data: accounts } = await supabase.from("accounts").select("id, handle, timezone").order("handle");
  const posts = await loadPosts(supabase, period, account);
  // Latest reading per post (the view only returns the reader's workspace).
  const { data: latest } = await supabase.from("post_stats_latest").select("*").returns<PostStats[]>();
  /** Without ads, as Instagram gives them by default. */
  const withoutAds = new Map((latest ?? []).map((s) => [s.variant_id, s]));
  const statsOf = new Map((latest ?? []).map((s) => [s.variant_id, shownStats(s)]));
  const { data: audience } = await supabase.from("account_stats_latest").select("*").returns<AccountStats[]>();
  const audienceOf = new Map((audience ?? []).map((a) => [a.account_id, a]));
  const { count: syncing } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("type", "sync_post_stats")
    .in("status", ["queued", "running"]);

  const value = (p: Post): number | null =>
    sort === "published" ? new Date(p.published_at).getTime() : (statsOf.get(p.id)?.[sort] ?? null);
  const rows = [...posts].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; // no numbers yet: last
    return dir === "desc" ? y - x : x - y;
  });

  // First slide (or a reel's cover) as the thumbnail.
  const thumbOf = (p: Post) => p.cover_path ?? (p.media[0]?.kind === "image" ? p.media[0].path : null);
  const paths = [...new Set(rows.map(thumbOf).filter((x): x is string => !!x))];
  const { data: signed } = paths.length
    ? await supabase.storage.from("media").createSignedUrls(paths, 3600)
    : { data: [] as { path: string | null; signedUrl: string }[] };
  const urlOf = (path: string | null) => (path ? (signed?.find((s) => s.path === path)?.signedUrl ?? "") : "");

  const handleOf = new Map((accounts ?? []).map((a) => [a.id, a]));
  const shown = rows.map((p) => statsOf.get(p.id)).filter((s): s is PostStats => !!s);
  const lastSync = shown.map((s) => s.fetched_at).sort().pop();
  const noInsights = shown.length > 0 && shown.every((s) => s.views === null);
  const withViews = shown.filter((s) => s.views !== null);
  const organic = withViews.map((s) => withoutAds.get(s.variant_id)!);
  const promoted = organic.some(isPromoted);

  const params = { period, account, sort, dir };
  const href = (change: Partial<typeof params>) => `/stats?${new URLSearchParams({ ...params, ...change })}`;
  const chip = (active: boolean) =>
    `rounded px-2 py-0.5 ${active ? "bg-indigo-600 text-white" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"}`;

  return (
    <div className="space-y-4">
      {(syncing ?? 0) > 0 && <AutoRefresh />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold">Stats</h1>
          <p className="text-sm text-zinc-500">
            Instagram and TikTok numbers for posts published through the tool, read every 6 hours.{" "}
            {(syncing ?? 0) > 0 ? (
              <Working>Reading the latest numbers…</Working>
            ) : lastSync ? (
              `Updated ${ago(lastSync)}.`
            ) : (
              "Not read yet."
            )}
          </p>
        </div>
        <RefreshStatsButton />
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {PERIODS.map((p) => (
            <Link key={p.key} href={href({ period: p.key })} className={chip(period === p.key)}>
              {p.label}
              <LinkPending />
            </Link>
          ))}
        </div>
        {(accounts?.length ?? 0) > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Link href={href({ account: "all" })} className={chip(account === "all")}>
              All accounts
              <LinkPending />
            </Link>
            {accounts!.map((a) => (
              <Link key={a.id} href={href({ account: a.id })} className={chip(account === a.id)}>
                @{a.handle}
                <LinkPending />
              </Link>
            ))}
          </div>
        )}
      </div>

      {noInsights && (
        <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">
          Instagram only returned likes and comments. Views, reach, shares and saves need the{" "}
          <code>instagram_manage_insights</code> permission in your Meta login configuration; then click Reconnect on the{" "}
          <Link href="/accounts" className="underline">
            Accounts
          </Link>{" "}
          page.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Posts", value: fmt(rows.length) },
          { label: "Views", value: withViews.length ? fmt(sum(withViews.map((s) => s.views))) : "—", organic: fmt(sum(organic.map((s) => s.views))) },
          {
            label: "Views per post",
            value: withViews.length ? fmt(Math.round(sum(withViews.map((s) => s.views)) / withViews.length)) : "—",
            organic: fmt(Math.round(sum(organic.map((s) => s.views)) / Math.max(1, organic.length))),
          },
          { label: "Likes", value: shown.length ? fmt(sum(shown.map((s) => s.likes))) : "—", organic: fmt(sum(shown.map((s) => withoutAds.get(s.variant_id)!.likes))) },
        ].map((t) => (
          <div key={t.label} className="card py-3">
            <div className="text-xs text-zinc-500">{t.label}</div>
            <div className="text-xl font-semibold tabular-nums">{t.value}</div>
            {promoted && "organic" in t && <div className="text-xs text-zinc-500">{t.organic} without ads</div>}
          </div>
        ))}
      </div>

      <FormatsCard
        posts={posts
          .filter((p) => p.platform === "instagram")
          .map((p) => ({
            briefId: p.brief_id,
            accountId: p.account_id,
            kind: p.kind,
            views: withoutAds.get(p.id)?.views ?? null,
            reach: withoutAds.get(p.id)?.reach ?? null,
          }))}
      />

      {rows.length === 0 ? (
        <div className="card text-sm text-zinc-500">No posts published in this period.</div>
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-100 text-left text-xs text-zinc-500">
                <th className="px-4 py-2 font-medium">Post</th>
                <th className="px-2 py-2 font-medium">
                  <Link href={href({ sort: "published", dir: sort === "published" && dir === "desc" ? "asc" : "desc" })} className="hover:text-zinc-900">
                    Published{sort === "published" ? (dir === "desc" ? " ↓" : " ↑") : ""}
                    <LinkPending />
                  </Link>
                </th>
                {METRICS.map((m) => (
                  <th key={m.key} className="whitespace-nowrap px-2 py-2 text-right font-medium">
                    <Link
                      href={href({ sort: m.key, dir: sort === m.key && dir === "desc" ? "asc" : "desc" })}
                      className={`inline-flex items-center gap-1 hover:text-zinc-900 ${sort === m.key ? "text-zinc-900" : ""}`}
                      title={"hint" in m ? m.hint : `Sort by ${m.label.toLowerCase()}`}
                    >
                      <LinkPending />
                      {m.label}
                      {sort === m.key ? (dir === "desc" ? " ↓" : " ↑") : ""}
                    </Link>
                  </th>
                ))}
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((p) => {
                const s = statsOf.get(p.id);
                const own = withoutAds.get(p.id);
                const ad = own !== undefined && isPromoted(own);
                const a = handleOf.get(p.account_id);
                const topic = p.briefs?.pain_points
                  ? `${p.briefs.pain_points.audiences?.name ?? "Audience"}: ${p.briefs.pain_points.description}`
                  : p.briefs?.playbooks
                    ? `Playbook: ${p.briefs.playbooks.name}`
                    : "Uploaded";
                const thumb = urlOf(thumbOf(p));
                return (
                  <tr key={p.id} className="hover:bg-zinc-50">
                    <td className="px-4 py-2">
                      <Link href={`/review/${p.brief_id}`} className="flex min-w-72 items-center gap-3">
                        {thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={thumb} alt="" className="h-15 w-12 shrink-0 rounded object-cover" />
                        ) : (
                          <div className="flex h-15 w-12 shrink-0 items-center justify-center rounded bg-zinc-100 text-xs text-zinc-400">{p.kind}</div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{p.briefs?.title || p.caption.split("\n")[0] || "Untitled"}</span>
                            {ad && <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">Promoted</span>}
                          </div>
                          <div className="truncate text-xs text-zinc-500">{topic}</div>
                          <div className="text-xs text-zinc-400">
                            @{a?.handle ?? "?"} · {p.locale} · {p.platform === "instagram" && p.kind === "reel" ? "Reel" : p.kind === "reel" ? "video" : p.kind}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-xs text-zinc-500">
                      {formatInAccountTz(new Date(p.published_at), a?.timezone ?? "UTC")}
                    </td>
                    {METRICS.map((m) => (
                      <td key={m.key} className={`whitespace-nowrap px-2 py-2 text-right tabular-nums ${sort === m.key ? "font-semibold" : ""}`}>
                        {fmtMetric(m.key, s?.[m.key])}
                        {ad && countsAds(m.key) && own[m.key] !== s?.[m.key] && (
                          <div className="text-xs font-normal text-zinc-500" title="Without ads">
                            {fmt(own[m.key])}
                            <span className={m.key === "views" ? "" : "sr-only"}> without ads</span>
                          </div>
                        )}
                      </td>
                    ))}
                    <td className="px-4 py-2 text-right">
                      {p.permalink && (
                        <a href={p.permalink} target="_blank" rel="noreferrer" className="text-xs text-indigo-700 underline">
                          {p.permalink.includes("tiktok.com") ? "TikTok" : "Instagram"} ↗
                        </a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {promoted && (
            <p className="border-t border-zinc-100 px-4 py-3 text-xs text-zinc-600">
              Promoted posts show everything, as Instagram does. The small grey numbers below are without ads. Instagram gives other apps no totals
              for shares and saves, so these are always without ads and can be lower than in its own app. So are watch time and skip rate.
            </p>
          )}
        </div>
      )}

      {(accounts?.length ?? 0) > 0 && (
        <section className="space-y-3 pt-4">
          <div>
            <h2 className="font-semibold">Audience</h2>
            <p className="text-sm text-zinc-500">
              Per account, including posts made outside the tool. Instagram gives other apps no locations for a single post; its own app
              may show them under View insights.
            </p>
          </div>
          {accounts!
            .filter((a) => account === "all" || a.id === account)
            .map((a) => (
              <AudienceCard key={a.id} handle={a.handle} stats={audienceOf.get(a.id)} period={period} />
            ))}
        </section>
      )}
    </div>
  );
}
