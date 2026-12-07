import type { UgcStatus } from "@ma/core";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireBrand } from "@/lib/auth";
import { BulkForm, SelectAll } from "./bulk";
import { STATUS_GROUPS, UgcStatusBadge } from "./status";
import { CheckNowButton, CsvDownloads, ImportForm } from "./ugc-forms";

type Row = {
  id: string;
  platform: string;
  handle: string;
  profile_url: string | null;
  country: string | null;
  followers: number | null;
  fit_score: number | null;
  contact_email: string | null;
  status: UgcStatus;
  last_sent_at: string | null;
  next_action_at: string | null;
  last_error: string | null;
  last_reply: string | null;
};

const fmt = new Intl.NumberFormat("en", { notation: "compact" });
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");

export default async function UgcCreatorsPage({ searchParams }: PageProps<"/ugc">) {
  const sp = await searchParams;
  const groupKey = typeof sp.status === "string" ? sp.status : "all";
  const group = STATUS_GROUPS.find((g) => g.key === groupKey) ?? STATUS_GROUPS[0]!;
  const { supabase, brand } = await requireBrand();

  const { data: all } = await supabase.from("ugc_creators").select("status").eq("brand_id", brand.id).returns<{ status: UgcStatus }[]>();
  const count = (statuses: UgcStatus[]) => (all ?? []).filter((r) => statuses.length === 0 || statuses.includes(r.status)).length;

  let q = supabase
    .from("ugc_creators")
    .select("id, platform, handle, profile_url, country, followers, fit_score, contact_email, status, last_sent_at, next_action_at, last_error, last_reply")
    .eq("brand_id", brand.id)
    .order("fit_score", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(500);
  if (group.statuses.length) q = q.in("status", group.statuses);
  const { data: rows } = await q.returns<Row[]>();

  const { data: mailbox } = await supabase
    .from("ugc_settings")
    .select("from_email, mailbox_status, mailbox_error, mailbox_checked_at, paused")
    .eq("brand_id", brand.id)
    .maybeSingle<{ from_email: string; mailbox_status: string; mailbox_error: string | null; mailbox_checked_at: string | null; paused: boolean }>();
  const busy = (all ?? []).some((r) => r.status === "drafting");

  return (
    <div className="space-y-4">
      {busy && <AutoRefresh ms={5000} />}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-2">
          <h2 className="font-semibold">Import creators</h2>
          <p className="text-sm text-zinc-600">
            Upload the <code>creators.csv</code> your agent made (see <Link className="underline" href="/ugc/find">Find creators</Link>). Creators already on the list keep their status.
          </p>
          <ImportForm />
          <CsvDownloads />
        </section>
        <section className="card space-y-2">
          <h2 className="font-semibold">Mailbox</h2>
          {!mailbox?.from_email ? (
            <p className="text-sm text-zinc-600">
              Not connected. <Link className="underline" href="/ugc/settings">Connect your mailbox</Link> and fill in the offer to send emails.
            </p>
          ) : (
            <>
              <p className="text-sm text-zinc-600">
                {mailbox.from_email} ·{" "}
                {mailbox.mailbox_status === "connected" ? (
                  <span className="text-emerald-700">connected</span>
                ) : mailbox.mailbox_status === "error" ? (
                  <span className="text-red-600">error</span>
                ) : (
                  <span>not tested</span>
                )}
                {mailbox.paused && <span className="ml-1 text-amber-700">· sending paused</span>}
                {mailbox.mailbox_checked_at && <span className="text-zinc-400"> · checked {new Date(mailbox.mailbox_checked_at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}</span>}
              </p>
              {mailbox.mailbox_error && (
                <p className="text-xs text-red-600">
                  {mailbox.mailbox_error}{" "}
                  <Link href="/ugc/settings" className="underline">Fix it under Offer &amp; mailbox</Link>; nothing is sent until the mailbox connects.
                </p>
              )}
              <p className="text-xs text-zinc-500">Every 10 minutes: replies are read, then approved offers and due follow-ups are sent.</p>
              <CheckNowButton />
            </>
          )}
        </section>
      </div>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center gap-1 text-sm">
          {STATUS_GROUPS.map((g) => (
            <Link
              key={g.key}
              href={g.key === "all" ? "/ugc" : `/ugc?status=${g.key}`}
              className={`rounded-full px-3 py-1 ${g.key === group.key ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}
            >
              {g.label} <span className="opacity-60">{count(g.statuses)}</span>
            </Link>
          ))}
          <Link href="/ugc/export" prefetch={false} className="btn ml-auto">
            Export CSV
          </Link>
        </div>

        {(rows ?? []).length === 0 ? (
          <p className="py-6 text-center text-sm text-zinc-400">{(all ?? []).length === 0 ? "No creators yet. Import a CSV to start." : "Nobody here."}</p>
        ) : (
          <BulkForm>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-zinc-500">
                  <tr>
                    <th className="w-6 py-1"><SelectAll /></th>
                    <th>Creator</th>
                    <th>Country</th>
                    <th className="text-right">Followers</th>
                    <th className="text-center">Fit</th>
                    <th>Email</th>
                    <th>Status</th>
                    <th>Last email</th>
                    <th>Next</th>
                  </tr>
                </thead>
                <tbody>
                  {(rows ?? []).map((r) => (
                    <tr key={r.id} className="border-t border-zinc-100 align-top">
                      <td className="py-2"><input type="checkbox" name="ids" value={r.id} aria-label={`Tick @${r.handle}`} /></td>
                      <td className="py-2">
                        <Link href={`/ugc/${r.id}`} className="font-medium hover:underline">@{r.handle}</Link>
                        <span className="ml-1 text-xs text-zinc-400">{r.platform}</span>
                        {r.profile_url && <a href={r.profile_url} target="_blank" rel="noreferrer" className="ml-1 text-xs text-zinc-400 hover:underline">profile ↗</a>}
                        {r.last_error && <div className="max-w-md text-xs text-red-600">{r.last_error}</div>}
                        {r.last_reply && ["replied", "negotiating", "declined"].includes(r.status) && <div className="max-w-md truncate text-xs text-emerald-700">“{r.last_reply}”</div>}
                      </td>
                      <td className="py-2">{r.country}</td>
                      <td className="py-2 text-right tabular-nums">{r.followers != null ? fmt.format(r.followers) : ""}</td>
                      <td className="py-2 text-center">{r.fit_score ?? ""}</td>
                      <td className="py-2 text-xs">{r.contact_email ?? <span className="text-zinc-400">—</span>}</td>
                      <td className="py-2"><UgcStatusBadge status={r.status} /></td>
                      <td className="py-2 text-xs text-zinc-500">{day(r.last_sent_at)}</td>
                      <td className="py-2 text-xs text-zinc-500">{day(r.next_action_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </BulkForm>
        )}
      </section>
    </div>
  );
}
