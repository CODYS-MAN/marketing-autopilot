import { isInTikTokInbox, type VariantStatus } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { CalendarView, type CalendarItem } from "./calendar-view";

function monthBounds(ym: string | undefined) {
  const now = new Date();
  const [y, m] = ym && /^\d{4}-\d{2}$/.test(ym) ? ym.split("-").map(Number) : [now.getUTCFullYear(), now.getUTCMonth() + 1];
  const start = new Date(Date.UTC(y!, m! - 1, 1));
  return { y: y!, m: m!, start };
}

export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  const { supabase } = await requireBrand();
  const sp = await searchParams;
  const { y, m, start } = monthBounds(typeof sp.month === "string" ? sp.month : undefined);
  // Fetch a padded range; the client buckets by the viewer's local day.
  const from = new Date(start.getTime() - 7 * 86400_000);
  const to = new Date(Date.UTC(y, m, 1) + 7 * 86400_000);
  const { data } = await supabase
    .from("variants")
    .select("id, brief_id, locale, kind, status, scheduled_at, published_at, permalink, caption, draft_sent_at, accounts(handle)")
    .in("status", ["approved", "scheduled", "publishing", "published", "failed"])
    .gte("scheduled_at", from.toISOString())
    .lt("scheduled_at", to.toISOString())
    .order("scheduled_at")
    .returns<
      {
        id: string;
        brief_id: string;
        locale: string;
        kind: string;
        status: VariantStatus;
        scheduled_at: string;
        published_at: string | null;
        permalink: string | null;
        caption: string;
        draft_sent_at: string | null;
        accounts: { handle: string } | null;
      }[]
    >();

  const items: CalendarItem[] = (data ?? []).map((v) => ({
    id: v.id,
    briefId: v.brief_id,
    at: v.published_at ?? v.scheduled_at,
    status: v.status,
    label: isInTikTokInbox(v) ? "in TikTok inbox" : v.status,
    handle: v.accounts?.handle ?? "?",
    locale: v.locale,
    reel: v.kind === "reel",
    permalink: v.permalink,
    caption: v.caption.slice(0, 80),
  }));
  return <CalendarView year={y} month={m} items={items} />;
}
