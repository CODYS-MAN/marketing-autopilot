"use server";
import {
  canSetUgcStatus,
  initialUgcStatus,
  readCreatorsCsv,
  UGC_DRAFTABLE,
  UGC_FIND_FIELDS,
  UGC_OFFER_FIELDS,
  UGC_STATUSES,
  type UgcBrief,
  type UgcStatus,
} from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";
import { testMailbox } from "@/lib/mailbox";
import { createAdminClient } from "@/lib/supabase/server";

export type ActionResult = { ok?: string; error?: string; details?: string[] };
type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function run(fn: (ctx: Ctx) => Promise<string | ActionResult>): Promise<ActionResult> {
  try {
    const r = await fn(await requireBrand());
    refresh();
    return typeof r === "string" ? { ok: r } : r;
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

const Id = z.string().uuid();
const Status = z.enum(UGC_STATUSES);

async function audit(ctx: Ctx, action: string, entity: string, id: string, data: Record<string, unknown> = {}) {
  await ctx.supabase.from("audit_log").insert({ action, entity, entity_id: id, data });
}

// ---------------------------------------------------------------------------------------------
// Brief
// ---------------------------------------------------------------------------------------------

/** Saves the fields present in the form (the Find page and the Offer page each send their own). */
export async function saveBrief(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const { data: row } = await ctx.supabase.from("ugc_settings").select("brief").eq("brand_id", ctx.brand.id).maybeSingle<{ brief: UgcBrief }>();
    const brief: UgcBrief = { ...(row?.brief ?? {}) };
    for (const f of [...UGC_FIND_FIELDS, ...UGC_OFFER_FIELDS]) {
      const v = form.get(f.key);
      if (typeof v === "string") brief[f.key] = v.trim().slice(0, 2000);
    }
    const { error } = await ctx.supabase.from("ugc_settings").upsert({ brand_id: ctx.brand.id, brief }, { onConflict: "brand_id" });
    if (error) throw new Error(error.message);
    return "Saved";
  });
}

// ---------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------

const MAX_IMPORT = 2000;

export async function importCreators(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const file = form.get("file");
    let text = typeof form.get("text") === "string" ? String(form.get("text")) : "";
    let source = "csv";
    if (file instanceof File && file.size > 0) {
      if (file.size > 5_000_000) throw new Error("The file is over 5 MB.");
      text = await file.text();
      source = file.name.slice(0, 120);
    }
    if (!text.trim()) throw new Error("Choose a CSV file first.");
    const { creators, errors } = readCreatorsCsv(text);
    if (creators.length === 0) return { error: errors[0] ?? "No creators found in the file.", details: errors.slice(1, 20) };
    if (creators.length > MAX_IMPORT) throw new Error(`That's ${creators.length} creators; import at most ${MAX_IMPORT} at a time.`);

    const rows = creators.map((c) => ({ ...c, brand_id: ctx.brand.id, status: initialUgcStatus(c), source }));
    const { data, error } = await ctx.supabase
      .from("ugc_creators")
      .upsert(rows, { onConflict: "brand_id,platform,handle", ignoreDuplicates: true })
      .select("id, status");
    if (error) throw new Error(error.message);
    const added = data?.length ?? 0;
    const withEmail = (data ?? []).filter((r) => r.status === "new").length;
    const existing = creators.length - added;
    await audit(ctx, "ugc_imported", "ugc_creators", ctx.brand.id, { added, existing, source });
    const parts = [`Added ${added} creator${added === 1 ? "" : "s"} (${withEmail} with an email, ${added - withEmail} for DMs).`];
    if (existing > 0) parts.push(`${existing} ${existing === 1 ? "was" : "were"} already on the list and kept their status.`);
    return { ok: parts.join(" "), details: errors.slice(0, 20) };
  });
}

// ---------------------------------------------------------------------------------------------
// Drafting, approving, statuses
// ---------------------------------------------------------------------------------------------

async function enqueueDrafts(ctx: Ctx) {
  const { error } = await ctx.supabase
    .from("jobs")
    .insert({ owner_id: ctx.user.id, type: "ugc_draft_offers", payload: { brand_id: ctx.brand.id }, dedupe_key: `ugc_draft:${ctx.brand.id}`, max_attempts: 3 });
  // A draft job already waiting picks these up too.
  if (error && error.code !== "23505") throw new Error(error.message);
}

function ids(form: FormData): string[] {
  return z.array(Id).max(2000).parse(form.getAll("ids").map(String));
}

/** Draft offers for the selected creators, or for every new creator with an email when none are selected. */
export async function draftOffers(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const selected = ids(form);
    let q = ctx.supabase.from("ugc_creators").update({ status: "drafting", last_error: null }).eq("brand_id", ctx.brand.id).not("contact_email", "is", null);
    q = selected.length ? q.in("id", selected).in("status", UGC_DRAFTABLE) : q.eq("status", "new");
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    const n = data?.length ?? 0;
    if (n === 0) return { error: selected.length ? "None of the selected creators can be drafted (they need an email and the status New or To approve)." : "No new creators with an email to draft." };
    await enqueueDrafts(ctx);
    return `Drafting ${n} offer${n === 1 ? "" : "s"}. They'll appear under "To approve" in a minute or two.`;
  });
}

export async function approveCreators(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const selected = ids(form);
    if (selected.length === 0) throw new Error("Select creators to approve.");
    const { data, error } = await ctx.supabase.from("ugc_creators").update({ status: "approved" }).eq("brand_id", ctx.brand.id).in("id", selected).eq("status", "drafted").select("id");
    if (error) throw new Error(error.message);
    const n = data?.length ?? 0;
    if (n === 0) return { error: "Only creators with a drafted offer (To approve) can be approved." };
    await audit(ctx, "ugc_approved", "ugc_creators", ctx.brand.id, { count: n });
    return `Approved ${n}. They'll be sent from your mailbox within the daily limit, a few every 10 minutes.`;
  });
}

export async function skipCreators(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const selected = ids(form);
    if (selected.length === 0) throw new Error("Select creators to skip.");
    const { data, error } = await ctx.supabase
      .from("ugc_creators")
      .update({ status: "skipped" })
      .eq("brand_id", ctx.brand.id)
      .in("id", selected)
      .in("status", ["new", "needs_dm", "drafted", "bounced"])
      .select("id");
    if (error) throw new Error(error.message);
    return `Skipped ${data?.length ?? 0}.`;
  });
}

export async function setCreatorStatus(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const to = Status.parse(form.get("status"));
    const { data: c } = await ctx.supabase.from("ugc_creators").select("status").eq("id", id).eq("brand_id", ctx.brand.id).maybeSingle<{ status: UgcStatus }>();
    if (!c) throw new Error("Creator not found.");
    if (to === "drafting") {
      if (!UGC_DRAFTABLE.includes(c.status)) throw new Error("This creator can't be redrafted now.");
      const { error } = await ctx.supabase.from("ugc_creators").update({ status: "drafting", last_error: null }).eq("id", id);
      if (error) throw new Error(error.message);
      await enqueueDrafts(ctx);
      return "Drafting…";
    }
    if (!canSetUgcStatus(c.status, to)) throw new Error(`Can't change ${c.status} to ${to}.`);
    const { error } = await ctx.supabase.from("ugc_creators").update({ status: to }).eq("id", id).eq("status", c.status);
    if (error) throw new Error(error.message);
    await audit(ctx, "ugc_status", "ugc_creator", id, { from: c.status, to });
    return "Updated";
  });
}

export async function saveCreator(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const text = (name: string, max: number) => {
      const v = form.get(name);
      return typeof v === "string" ? v.trim().slice(0, max) || null : undefined;
    };
    const emailRaw = text("contact_email", 320);
    const contact_email = emailRaw === undefined ? undefined : emailRaw === null ? null : z.string().email("That email address doesn't look right").parse(emailRaw.toLowerCase());
    const patch = Object.fromEntries(
      Object.entries({
        contact_email,
        email_subject: text("email_subject", 200),
        email_body: text("email_body", 5000),
        follow_up_1_body: text("follow_up_1_body", 2000),
        follow_up_2_body: text("follow_up_2_body", 2000),
        notes: text("notes", 1000),
      }).filter(([, v]) => v !== undefined),
    );
    const { error } = await ctx.supabase.from("ugc_creators").update(patch).eq("id", id).eq("brand_id", ctx.brand.id);
    if (error) throw new Error(error.message);
    return "Saved";
  });
}

export async function deleteCreator(form: FormData): Promise<void> {
  const ctx = await requireBrand();
  const id = Id.parse(form.get("id"));
  await ctx.supabase.from("ugc_creators").delete().eq("id", id).eq("brand_id", ctx.brand.id).in("status", ["new", "needs_dm", "drafted", "skipped", "bounced"]);
  refresh();
}

// ---------------------------------------------------------------------------------------------
// Mailbox
// ---------------------------------------------------------------------------------------------

const Host = z
  .string()
  .trim()
  .min(3, "Enter the server address")
  .max(200)
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "A server address looks like smtp.example.com")
  .refine((h) => !/(^|\.)(localhost|local|internal)$/i.test(h), "Use your mail provider's public server address");
const Port = z.coerce.number().int().min(1).max(65535);

export async function saveMailbox(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const m = z
      .object({
        from_name: z.string().trim().max(120),
        from_email: z.string().trim().toLowerCase().email("Enter the address emails are sent from"),
        username: z.string().trim().max(320),
        smtp_host: Host,
        smtp_port: Port,
        imap_host: Host,
        imap_port: Port,
        daily_limit: z.coerce.number().int().min(1, "At least 1 a day").max(200, "At most 200 a day"),
      })
      .parse(Object.fromEntries(form));
    const username = m.username || m.from_email;
    const paused = form.get("paused") === "on";
    const { error } = await ctx.supabase.from("ugc_settings").upsert({ brand_id: ctx.brand.id, ...m, username, paused }, { onConflict: "brand_id" });
    if (error) throw new Error(error.message);

    const password = String(form.get("password") ?? "").replace(/\s+/g, "");
    if (password) {
      const { error: pe } = await ctx.supabase.rpc("set_ugc_mailbox_password", { p_brand: ctx.brand.id, p_password: password });
      if (pe) throw new Error(pe.message);
    }
    const admin = createAdminClient();
    const { data: stored } = await admin.rpc("get_ugc_mailbox_password", { p_brand: ctx.brand.id });
    if (!stored) return { ok: "Saved. Add the app password to connect the mailbox." };

    const problem = await testMailbox({ ...m, username, password: stored as string });
    await admin
      .from("ugc_settings")
      .update({ mailbox_status: problem ? "error" : "connected", mailbox_error: problem, mailbox_checked_at: new Date().toISOString() })
      .eq("brand_id", ctx.brand.id);
    await audit(ctx, "ugc_mailbox_saved", "ugc_settings", ctx.brand.id, { from_email: m.from_email, ok: !problem });
    if (problem) return { error: `Saved, but the mailbox didn't connect. ${problem}` };
    return paused ? "Saved and connected. Sending is paused." : "Saved and connected. Approved offers will be sent from this mailbox.";
  });
}

/** Read replies and send what's due now, instead of waiting for the 10-minute timer. */
export async function checkMailNow(): Promise<ActionResult> {
  return run(async (ctx) => {
    const { error } = await ctx.supabase.from("jobs").insert({ owner_id: ctx.user.id, type: "ugc_mail_sync", payload: {}, dedupe_key: "ugc_mail_sync", max_attempts: 1 });
    if (error && error.code !== "23505") throw new Error(error.message);
    return "Checking the mailbox now.";
  });
}
