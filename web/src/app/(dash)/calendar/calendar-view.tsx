"use client";
import type { VariantStatus } from "@ma/core";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { LinkPending } from "@/components/link-pending";

const noopSubscribe = () => () => {};

export interface CalendarItem {
  id: string;
  briefId: string;
  at: string;
  status: VariantStatus;
  /** Status in words. */
  label: string;
  handle: string;
  locale: string;
  reel: boolean;
  permalink: string | null;
  caption: string;
}

const DOT: Partial<Record<VariantStatus, string>> = {
  approved: "bg-sky-500",
  scheduled: "bg-indigo-500",
  publishing: "bg-violet-500",
  published: "bg-emerald-500",
  failed: "bg-red-500",
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function CalendarView({ year, month, items }: { year: number; month: number; items: CalendarItem[] }) {
  // Day buckets, times and labels all use the browser's timezone and locale, which the
  // server doesn't know, so the grid is rendered in the browser only (no hydration mismatch).
  const inBrowser = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!inBrowser) return <div className="h-[36rem] animate-pulse rounded-lg bg-zinc-100" />;

  const first = new Date(year, month - 1, 1);
  const gridStart = new Date(first);
  gridStart.setDate(1 - ((first.getDay() + 6) % 7)); // weeks start Monday
  const days = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
  const byDay = new Map<string, CalendarItem[]>();
  for (const it of items) {
    const k = ymd(new Date(it.at));
    byDay.set(k, [...(byDay.get(k) ?? []), it]);
  }
  const prev = month === 1 ? `${year - 1}-12` : `${year}-${pad(month - 1)}`;
  const next = month === 12 ? `${year + 1}-01` : `${year}-${pad(month + 1)}`;
  const today = ymd(new Date());
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold">
          {first.toLocaleString(undefined, { month: "long", year: "numeric" })}
        </h1>
        <Link className="btn" href={`/calendar?month=${prev}`} aria-label="Previous month">
          <LinkPending>←</LinkPending>
        </Link>
        <Link className="btn" href={`/calendar?month=${next}`} aria-label="Next month">
          <LinkPending>→</LinkPending>
        </Link>
        <span className="ml-auto text-xs text-zinc-500">Times shown in your browser timezone ({tz})</span>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-zinc-200 bg-zinc-200 text-sm">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div key={d} className="bg-zinc-50 px-2 py-1 text-xs font-medium text-zinc-500">{d}</div>
        ))}
        {days.map((d) => {
          const k = ymd(d);
          const list = byDay.get(k) ?? [];
          return (
            <div key={k} className={`min-h-28 bg-white p-1.5 ${d.getMonth() !== month - 1 ? "opacity-40" : ""}`}>
              <div className={`mb-1 text-xs ${k === today ? "font-bold text-indigo-700" : "text-zinc-500"}`}>{d.getDate()}</div>
              <div className="space-y-1">
                {list.map((it) => (
                  <Link
                    key={it.id}
                    href={it.permalink ?? `/review/${it.briefId}`}
                    target={it.permalink ? "_blank" : undefined}
                    title={`${it.label}: ${it.caption}`}
                    className="flex items-center gap-1 truncate rounded px-1 text-xs hover:bg-zinc-100"
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[it.status] ?? "bg-zinc-400"}`} />
                    {new Date(it.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} {it.reel && "Reel "}@{it.handle}
                    <span className="text-zinc-400">{it.locale}</span>
                  </Link>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex gap-4 text-xs text-zinc-500">
        {Object.entries(DOT).map(([s, c]) => (
          <span key={s} className="flex items-center gap-1"><span className={`h-2 w-2 rounded-full ${c}`} />{s}</span>
        ))}
      </div>
    </div>
  );
}
