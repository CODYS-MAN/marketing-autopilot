import { UGC_DEFAULT_DAILY_LIMIT, UGC_OFFER_FIELDS, type UgcBrief } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { MailboxForm, OfferForm } from "../ugc-forms";

type Settings = {
  brief: UgcBrief;
  from_name: string;
  from_email: string;
  username: string;
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
  daily_limit: number;
  paused: boolean;
  password_secret_id: string | null;
  mailbox_status: string;
  mailbox_error: string | null;
};

export default async function UgcSettingsPage() {
  const { supabase, brand } = await requireBrand();
  const { data: s } = await supabase.from("ugc_settings").select("*").eq("brand_id", brand.id).maybeSingle<Settings>();
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <OfferForm fields={UGC_OFFER_FIELDS} initial={s?.brief ?? {}} />
      <div className="space-y-3">
        {s?.mailbox_status === "error" && s.mailbox_error && (
          <p className="rounded-md bg-red-50 p-2 text-sm text-red-700">The mailbox has a problem: {s.mailbox_error}</p>
        )}
        {s?.mailbox_status === "connected" && <p className="rounded-md bg-emerald-50 p-2 text-sm text-emerald-800">Mailbox connected.</p>}
        <MailboxForm
          initial={{
            from_name: s?.from_name ?? "",
            from_email: s?.from_email ?? "",
            username: s?.username ?? "",
            smtp_host: s?.smtp_host || "smtp.gmail.com",
            smtp_port: s?.smtp_port ?? 465,
            imap_host: s?.imap_host || "imap.gmail.com",
            imap_port: s?.imap_port ?? 993,
            daily_limit: s?.daily_limit ?? UGC_DEFAULT_DAILY_LIMIT,
            paused: s?.paused ?? false,
            has_password: !!s?.password_secret_id,
          }}
        />
      </div>
    </div>
  );
}
