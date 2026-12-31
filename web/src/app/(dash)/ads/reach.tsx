import { AGE_GROUPS, chosenWords, type CompetitorAudience } from "@ma/core";
import Link from "next/link";
import { country, num } from "./format";

const percent = (share: number) => (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`);

/** What each competitor chose, and whom its ads reached. The darker a cell, the larger the share. */
export function ReachTable({ rows, countries, links = false }: { rows: CompetitorAudience[]; countries: Map<string, string[]>; links?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-zinc-500">
          <tr>
            {links && <th rowSpan={2} className="py-2 pr-4 align-bottom font-medium">Name</th>}
            <th colSpan={AGE_GROUPS.length} scope="colgroup" className="px-0.5 pt-2 font-medium">Who the ads reached, by age</th>
            <th rowSpan={2} className="px-3 py-2 text-right align-bottom font-medium">Women</th>
            <th rowSpan={2} className="min-w-48 px-3 py-2 align-bottom font-medium">What they chose</th>
            <th rowSpan={2} className="py-2 pl-3 text-right align-bottom font-medium">People reached</th>
          </tr>
          <tr>{AGE_GROUPS.map((a) => <th key={a} className="min-w-12 px-0.5 py-1 text-center font-medium tabular-nums">{a.replace("-", "–")}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const where = countries.get(r.competitor_id) ?? [];
            return (
              <tr key={r.competitor_id} className="border-t border-zinc-100">
                {links && <th scope="row" className="py-2 pr-4 text-left font-medium"><Link href={`/ads/${r.competitor_id}`} className="hover:underline">{r.competitor}</Link></th>}
                {r.reached ? (
                  <>
                    {r.reached.ages.map((a) => (
                      <td key={a.age} className="px-0.5 py-1">
                        <div className="rounded px-1 py-1.5 text-center tabular-nums" style={{ backgroundColor: `rgb(79 70 229 / ${(a.share * 0.6).toFixed(3)})` }}>{percent(a.share)}</div>
                      </td>
                    ))}
                    <td className="px-3 py-2 text-right tabular-nums">{r.reached.women === null ? "—" : percent(r.reached.women)}</td>
                  </>
                ) : (
                  <td colSpan={AGE_GROUPS.length + 1} className="px-0.5 py-2 text-zinc-500">Not known yet</td>
                )}
                <td className="px-3 py-2">
                  {r.ages.length ? chosenWords(r.ages) : "Ages not known"}{r.genders.length > 0 && `, ${chosenWords(r.genders)}`}
                  {where.length > 0 && <div className="text-xs text-zinc-500" title={where.map(country).join("\n")}>{where.slice(0, 3).map(country).join(", ")}{where.length > 3 && ` +${where.length - 3}`}</div>}
                </td>
                <td className="py-2 pl-3 text-right tabular-nums">{r.reached ? num(r.reached.total) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Belongs under every table: without it the numbers say more than they can. */
export const ReachNotes = () => (
  <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-500">
    <li>Most companies leave their choice wide and let Meta find the people who react. So who the ads reached says more than what they chose.</li>
    <li>The numbers are Meta&rsquo;s estimates for the EU, the UK and Brazil in the past year, added up over all ads. One person can count more than once.</li>
    <li>The share of women leaves out people whose gender Meta doesn&rsquo;t give. That&rsquo;s nearly everybody aged 13&ndash;17, so this number is about adults.</li>
    <li>Meta doesn&rsquo;t show anybody which interests or customer lists a competitor picked, or what results it got.</li>
  </ul>
);
