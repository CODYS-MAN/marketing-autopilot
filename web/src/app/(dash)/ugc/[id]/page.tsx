import { manualUgcStatuses, UGC_DRAFTABLE, type UgcBrief, type UgcStatus, ugcFooter } from "@ma/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { SubmitButton } from "@/components/submit-button";
import { requireBrand } from "@/lib/auth";
import { deleteCreator } from "../actions";
import { UgcStatusBadge } from "../status";
import { CreatorForm } from "../ugc-forms";
import { StatusButtons } from "./status-buttons";

type Creator = {
  id: string;
  platform: string;
  handle: string;
  profile_url: string | null;
  country: string | null;
  followers: number | null;
  avg_views: number | null;
  bio: string | null;
  contact_email: string | null;
  contact_source: string | null;
  bio_link: string | null;
  sample_video_url: string | null;
  fit_score: number | null;
  fit_reason: string | null;
  notes: string | null;
  status: UgcStatus;
  email_subject: string | null;
  email_body: string | null;
  follow_up_1_body: string | null;
  follow_up_2_body: string | null;
  last_error: string | null;
  next_action_at: string | null;
  source: string | null;
};
type Message = { id: number; direction: "in" | "out"; kind: string; subject: string | null; body: string | null; created_at: string };

/** What the button that moves a creator to each status says. */
const ACTION: Record<UgcStatus, string> = {
  new: "Back to New",
  needs_dm: "Contact by DM instead",
  dm_sent: "I sent a DM",
  drafting: "Draft offer",
  drafted: "Unapprove",
  approved: "Approve",
  sent: "Sent",
  follow_up_1: "Follow-up 1",
  follow_up_2: "Follow-up 2",
  replied: "They replied",
  negotiating: "Negotiating",
  hired: "Hired",
  declined: "Declined",
  no_reply: "No reply",
  bounced: "Bounced",
  skipped: "Skip",
};

const KIND: Record<string, string> = {
  offer: "Offer sent",
  follow_up_1: "Follow-up 1 sent",
  follow_up_2: "Follow-up 2 sent",
  reply: "Reply",
  opt_out: "Said no",
  bounce: "Bounced",
  auto_reply: "Automatic reply",
};

export default async function UgcCreatorPage({ params }: PageProps<"/ugc/[id]">) {
  const { id } = await params;
  const { supabase, brand } = await requireBrand();
  const { data: c } = await supabase.from("ugc_creators").select("*").eq("id", id).eq("brand_id", brand.id).maybeSingle<Creator>();
  if (!c) notFound();
  const { data: messages } = await supabase.from("ugc_messages").select("id, direction, kind, subject, body, created_at").eq("creator_id", c.id).order("created_at").returns<Message[]>();
  const { data: s } = await supabase.from("ugc_settings").select("brief").eq("brand_id", brand.id).maybeSingle<{ brief: UgcBrief }>();
  const editable = ["new", "needs_dm", "drafted", "approved", "skipped", "bounced"].includes(c.status);
  const moves = [...(UGC_DRAFTABLE.includes(c.status) && c.contact_email ? (["drafting"] as UgcStatus[]) : []), ...manualUgcStatuses(c.status)];

  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
      {c.status === "drafting" && <AutoRefresh ms={4000} />}
      <section className="card h-fit space-y-3 text-sm">
        <Link href="/ugc" className="text-xs text-zinc-500 hover:underline">← All creators</Link>
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">@{c.handle}</h2>
          <span className="text-xs text-zinc-400">{c.platform}</span>
          <UgcStatusBadge status={c.status} />
        </div>
        {c.last_error && <p className="rounded bg-red-50 p-2 text-xs text-red-700">{c.last_error}</p>}
        <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
          {c.profile_url && (<><dt className="text-zinc-500">Profile</dt><dd><a className="underline" href={c.profile_url} target="_blank" rel="noreferrer">{c.profile_url}</a></dd></>)}
          {c.country && (<><dt className="text-zinc-500">Country</dt><dd>{c.country}</dd></>)}
          {c.followers != null && (<><dt className="text-zinc-500">Followers</dt><dd>{c.followers.toLocaleString("en")}</dd></>)}
          {c.avg_views != null && (<><dt className="text-zinc-500">Typical views</dt><dd>{c.avg_views.toLocaleString("en")}</dd></>)}
          {c.fit_score != null && (<><dt className="text-zinc-500">Fit</dt><dd>{c.fit_score}/5 {c.fit_reason && <span className="text-zinc-500">— {c.fit_reason}</span>}</dd></>)}
          {c.bio && (<><dt className="text-zinc-500">Bio</dt><dd className="whitespace-pre-wrap">{c.bio}</dd></>)}
          {c.bio_link && (<><dt className="text-zinc-500">Bio link</dt><dd><a className="underline" href={c.bio_link} target="_blank" rel="noreferrer">{c.bio_link}</a></dd></>)}
          {c.sample_video_url && (<><dt className="text-zinc-500">Sample</dt><dd><a className="underline" href={c.sample_video_url} target="_blank" rel="noreferrer">video ↗</a></dd></>)}
          {c.contact_source && (<><dt className="text-zinc-500">Email from</dt><dd>{c.contact_source}</dd></>)}
          {c.source && (<><dt className="text-zinc-500">Imported from</dt><dd>{c.source}</dd></>)}
          {c.next_action_at && (<><dt className="text-zinc-500">Next step</dt><dd>{new Date(c.next_action_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</dd></>)}
        </dl>
        {moves.length > 0 && <StatusButtons id={c.id} moves={moves.map((m) => ({ status: m, label: m === "drafting" && c.email_body ? "Redraft" : ACTION[m] }))} />}
        {["new", "needs_dm", "drafted", "skipped", "bounced"].includes(c.status) && (
          <form action={deleteCreator}>
            <input type="hidden" name="id" value={c.id} />
            <SubmitButton className="text-xs text-red-600 hover:underline">Remove from the list</SubmitButton>
          </form>
        )}
      </section>

      <div className="space-y-6">
        <section className="card space-y-3">
          <h2 className="font-semibold">Emails</h2>
          {!c.email_body && c.status !== "drafting" && (
            <p className="text-sm text-zinc-500">{c.contact_email ? "No draft yet. Click “Draft offer”." : "No email address. Add one to send an offer, or contact them by DM."}</p>
          )}
          {c.status === "drafting" && <p className="text-sm text-amber-700">Claude is writing the offer…</p>}
          <CreatorForm c={c} editable={editable} />
          <div>
            <p className="label">Added to every email</p>
            <pre className="whitespace-pre-wrap rounded-md bg-zinc-50 p-2 text-xs text-zinc-500">{ugcFooter(s?.brief ?? {})}</pre>
          </div>
        </section>

        <section className="card space-y-3">
          <h2 className="font-semibold">History</h2>
          {(messages ?? []).length === 0 ? (
            <p className="text-sm text-zinc-400">Nothing sent or received yet.</p>
          ) : (
            <ol className="space-y-3">
              {(messages ?? []).map((m) => (
                <li key={m.id} className={`rounded-md border p-3 text-sm ${m.direction === "in" ? "border-emerald-200 bg-emerald-50/50" : "border-zinc-200"}`}>
                  <div className="mb-1 flex justify-between text-xs text-zinc-500">
                    <span className="font-medium text-zinc-700">{KIND[m.kind] ?? m.kind}</span>
                    <span>{new Date(m.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</span>
                  </div>
                  {m.subject && <div className="text-xs text-zinc-500">{m.subject}</div>}
                  <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap font-sans">{m.body}</pre>
                </li>
              ))}
            </ol>
          )}
          <p className="text-xs text-zinc-500">Answer replies from your own mailbox; this page shows what arrived and stops the follow-ups.</p>
        </section>
      </div>
    </div>
  );
}
