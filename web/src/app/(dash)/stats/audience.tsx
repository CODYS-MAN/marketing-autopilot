import type { AccountStats, Demographics } from "@ma/core";

/** Instagram shows follower and engagement demographics only from this many of each. */
const DEMOGRAPHICS_MIN = 100;
const TOP = 8;

const WHO: Record<string, string> = { FOLLOWER: "Followers", NON_FOLLOWER: "Not followers", UNKNOWN: "Unknown" };
const FORMAT: Record<string, string> = {
  REEL: "Reels",
  REELS: "Reels",
  CAROUSEL_CONTAINER: "Carousels",
  POST: "Single images",
  FEED: "Feed posts",
  STORY: "Stories",
  AD: "Ads",
  UNKNOWN: "Unknown",
};
const regions = new Intl.DisplayNames(["en"], { type: "region" });

function countryName(code: string) {
  try {
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "Madrid, Comunidad de Madrid" → "Madrid" (the full name is the hover text). */
const cityName = (city: string) => city.split(",")[0]!.trim() || city;

type Item = { label: string; value: number; detail?: string };

/**
 * One bar per row with its number printed, so the colour carries no meaning. With a `total` the bars
 * are shares of it, with percentages; without one they are relative to the largest row.
 */
function Bars({ items, total }: { items: Item[]; total?: number }) {
  const full = total ?? Math.max(...items.map((x) => x.value), 1);
  return (
    <table className="w-full text-sm">
      <tbody>
        {items.map((x, i) => {
          const share = full ? x.value / full : 0;
          return (
            <tr key={`${x.label}-${i}`} title={x.detail}>
              <th scope="row" className="w-32 max-w-32 truncate py-1 pr-3 text-left font-normal text-zinc-700">
                {x.label}
              </th>
              <td className="py-1">
                <div className="h-2 rounded-r bg-zinc-100">
                  <div className="h-2 rounded-r bg-indigo-600" style={{ width: `${Math.max(share * 100, x.value ? 1 : 0)}%` }} />
                </div>
              </td>
              <td className="w-14 py-1 pl-3 text-right tabular-nums">{x.value.toLocaleString("en-US")}</td>
              {total !== undefined && <td className="w-12 py-1 pl-2 text-right text-xs tabular-nums text-zinc-500">{Math.round(share * 100)}%</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Adds up rows by one of their keys, largest first, with the other key's split as the hover text. */
function group<R extends { value: number }>(rows: R[], by: (r: R) => string, other: (r: R) => string): Item[] {
  const groups = new Map<string, R[]>();
  for (const r of rows) groups.set(by(r), [...(groups.get(by(r)) ?? []), r]);
  return [...groups]
    .map(([label, list]) => ({
      label,
      value: list.reduce((a, r) => a + r.value, 0),
      detail: [...list].sort((a, b) => b.value - a.value).map((r) => `${other(r)}: ${r.value.toLocaleString("en-US")}`).join(" · "),
    }))
    .sort((a, b) => b.value - a.value);
}

function Places({ title, data, missing }: { title: string; data: Demographics | undefined; missing: string }) {
  const lists = [
    { by: "country", list: data?.country, name: countryName },
    { by: "city", list: data?.city, name: cityName },
  ];
  // Nothing at all: one line instead of two empty lists.
  if (lists.every((x) => !x.list?.length)) {
    const refused = lists.every((x) => !x.list);
    return (
      <div>
        <h4 className="mb-1 text-xs font-medium text-zinc-500">{title} by country and city</h4>
        <p className="text-sm text-zinc-500">{refused ? "Instagram didn't return this in the last reading." : missing}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-6 md:grid-cols-2">
      {lists.map(({ by, list, name }) => (
        <div key={by}>
          <h4 className="mb-1 text-xs font-medium text-zinc-500">
            {title} by {by}
          </h4>
          {!list ? (
            <p className="text-sm text-zinc-500">Instagram didn&apos;t return this in the last reading.</p>
          ) : list.length === 0 ? (
            <p className="text-sm text-zinc-500">{missing}</p>
          ) : (
            <>
              {/* Instagram lists its top 45 places only, so shares of the list would be misleading. */}
              <Bars items={list.slice(0, TOP).map((x) => ({ label: name(x.key), value: x.value, detail: x.key }))} />
              {list.length > TOP && <p className="mt-1 text-xs text-zinc-500">and {list.length - TOP} more</p>}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export function AudienceCard({ handle, stats, period }: { handle: string; stats: AccountStats | undefined; period: string }) {
  if (!stats)
    return (
      <div className="card text-sm text-zinc-500">
        <span className="font-medium text-zinc-900">@{handle}</span> · not read yet.
      </div>
    );
  // Instagram reads at most 30 days of account views.
  const days = period === "7" ? 7 : 30;
  const views = stats.views.find((v) => v.days === days);
  const who = (r: { follow: string }) => WHO[r.follow] ?? r.follow;
  const format = (r: { format: string }) => FORMAT[r.format] ?? r.format;
  const total = views?.rows.reduce((a, r) => a + r.value, 0) ?? 0;
  const followers = stats.followers;
  const followersMissing =
    followers !== null && followers < DEMOGRAPHICS_MIN
      ? `Not enough data yet: Instagram shows this from ${DEMOGRAPHICS_MIN} followers (${followers} now).`
      : "Nothing from Instagram yet; its numbers can lag by up to 48 hours.";
  const engagedMissing = `Not enough data yet: Instagram shows this from ${DEMOGRAPHICS_MIN} engagements in the last 30 days.`;
  return (
    <div className="card space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">@{handle}</h3>
        <span className="text-sm text-zinc-500">
          {followers === null ? "" : `${followers.toLocaleString("en-US")} follower${followers === 1 ? "" : "s"}`}
        </span>
      </div>
      <div>
        <p className="mb-2 text-sm text-zinc-700">
          {views ? (
            <>
              <span className="font-medium tabular-nums">{views.total.toLocaleString("en-US")} views</span> in the last {days} days
              {period === "90" || period === "all" ? " (the most Instagram gives for an account)" : ""}, across everything on the account.
            </>
          ) : (
            `Instagram didn't return the account's views of the last ${days} days.`
          )}
        </p>
        {views && total > 0 && (
          <div className="grid gap-6 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-xs font-medium text-zinc-500">Who watched</h4>
              <Bars items={group(views.rows, who, format)} total={total} />
            </div>
            <div>
              <h4 className="mb-1 text-xs font-medium text-zinc-500">What they watched</h4>
              <Bars items={group(views.rows, format, who)} total={total} />
            </div>
          </div>
        )}
      </div>
      <div className="space-y-4 border-t border-zinc-100 pt-4">
        <Places title="People reached" data={stats.audience.reached} missing="Nothing from Instagram yet. It needs enough people reached in the last 30 days, and can lag by up to 48 hours." />
        <Places title="Engaged people" data={stats.audience.engaged} missing={engagedMissing} />
        <Places title="Followers" data={stats.audience.followers} missing={followersMissing} />
      </div>
    </div>
  );
}
