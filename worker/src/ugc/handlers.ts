import { randomBytes } from "node:crypto";
import {
  classifyUgcInbound,
  missingOfferFields,
  stripQuoted,
  UGC_CONTACTED,
  UGC_DRAFT_SYSTEM,
  UGC_SEND_PER_RUN,
  type UgcBrief,
  type UgcEmailKind,
  type UgcStatus,
  ugcCreatorIdIn,
  ugcDraftRequest,
  ugcEmailText,
  ugcFollowUpSubject,
  ugcMessageId,
  ugcNextStep,
} from "@ma/core";
import { z } from "zod";
import type { StructuredStream } from "../claude";
import type { Db } from "../db";
import type { HandlerResult } from "../jobs";
import { log } from "../log";
import { type InboundMail, isRecipientRejected, type MailClient, type MailClientFactory } from "./mail";

export interface UgcDeps {
  db: Db;
  claude: () => StructuredStream;
  model: string;
  mail: MailClientFactory;
  now?: () => Date;
}

export interface CreatorRow {
  id: string;
  brand_id: string;
  platform: string;
  handle: string;
  country: string | null;
  followers: number | null;
  bio: string | null;
  fit_reason: string | null;
  notes: string | null;
  contact_email: string | null;
  status: UgcStatus;
  email_subject: string | null;
  email_body: string | null;
  follow_up_1_body: string | null;
  follow_up_2_body: string | null;
  last_sent_at: string | null;
  next_action_at: string | null;
  first_message_id: string | null;
  last_message_id: string | null;
}

interface SettingsRow {
  brand_id: string;
  mailbox_status: string;
  mailbox_error: string | null;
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
  imap_uidvalidity: number | null;
  imap_last_uid: number | null;
}

const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

// ---------------------------------------------------------------------------------------------
// Drafting
// ---------------------------------------------------------------------------------------------

export const DraftSchema = z.object({
  subject: z.string().describe("Subject line, under 60 characters"),
  body: z.string().describe("The first email: greeting, 80–150 words, signed with the sender's first name, no footer"),
  follow_up_1: z.string().describe("2–3 lines, sent 4 days later in the same thread"),
  follow_up_2: z.string().describe("2–3 lines, the last message, sent 7 days after follow-up 1"),
});

const DRAFTS_PER_RUN = 10;

export async function handleUgcDraftOffers(deps: UgcDeps, payload: { brand_id: string }): Promise<HandlerResult> {
  const { db } = deps;
  const settings = must(await db.from("ugc_settings").select("brief").eq("brand_id", payload.brand_id).maybeSingle(), "ugc_settings") as { brief: UgcBrief } | null;
  const brand = must(await db.from("brands").select("name, product_facts").eq("id", payload.brand_id).maybeSingle(), "brands") as { name: string; product_facts: string } | null;
  const brief: UgcBrief = { brand: brand?.name, product: brand?.product_facts?.split("\n")[0], ...(settings?.brief ?? {}) };
  const creators = must(
    await db.from("ugc_creators").select("*").eq("brand_id", payload.brand_id).eq("status", "drafting").order("created_at").limit(DRAFTS_PER_RUN + 1),
    "ugc_creators",
  ) as CreatorRow[];
  if (creators.length === 0) return { type: "done" };

  const back = (c: CreatorRow): UgcStatus => (c.email_body ? "drafted" : "new");
  const missing = missingOfferFields(brief);
  if (missing.length > 0) {
    const error = `Fill in the offer first (UGC → Offer & mailbox): ${missing.join(", ")}.`;
    for (const c of creators) await db.from("ugc_creators").update({ status: back(c), last_error: error }).eq("id", c.id).eq("status", "drafting");
    return { type: "done" };
  }

  for (const c of creators.slice(0, DRAFTS_PER_RUN)) {
    try {
      const draft = await deps.claude()({
        model: deps.model,
        system: UGC_DRAFT_SYSTEM,
        messages: [{ role: "user", content: ugcDraftRequest(brief, c) }],
        schema: DraftSchema,
        effort: "medium",
        maxTokens: 8000,
      });
      await db
        .from("ugc_creators")
        .update({
          status: "drafted",
          email_subject: draft.subject.trim().slice(0, 200),
          email_body: draft.body.trim(),
          follow_up_1_body: draft.follow_up_1.trim(),
          follow_up_2_body: draft.follow_up_2.trim(),
          last_error: null,
        })
        .eq("id", c.id)
        .eq("status", "drafting");
    } catch (e) {
      log.warn("ugc draft failed", { creator: c.id, error: (e as Error).message });
      await db.from("ugc_creators").update({ status: back(c), last_error: `Couldn't draft: ${(e as Error).message}` }).eq("id", c.id).eq("status", "drafting");
    }
  }
  return creators.length > DRAFTS_PER_RUN ? { type: "reschedule", runAt: new Date() } : { type: "done" };
}

// ---------------------------------------------------------------------------------------------
// The mail run: replies first, then sending
// ---------------------------------------------------------------------------------------------

/** Statuses in which a reply from this address belongs to the creator. */
const REPLYABLE: UgcStatus[] = ["sent", "follow_up_1", "follow_up_2", "replied", "negotiating", "hired", "no_reply"];

export async function handleUgcMailSync(deps: UgcDeps): Promise<HandlerResult> {
  const rows = must(
    await deps.db.from("ugc_settings").select("*").not("password_secret_id", "is", null).neq("smtp_host", "").neq("from_email", ""),
    "ugc_settings",
  ) as SettingsRow[];
  for (const s of rows) {
    // A rejected password isn't retried every 10 minutes (that can lock the account): saving the
    // mailbox again on the UGC page tests it and clears the error.
    if (isLoginRejected(s)) continue;
    const { data: password } = await deps.db.rpc("get_ugc_mailbox_password", { p_brand: s.brand_id });
    if (!password) continue;
    const client = deps.mail({ ...s, password: password as string });
    try {
      const inbound = s.imap_host ? await readInbox(deps, s, client) : 0;
      const sent = s.paused ? { sent: 0, followedUp: 0, closed: 0 } : await sendDue(deps, s, client);
      await deps.db.from("ugc_settings").update({ mailbox_status: "connected", mailbox_error: null, mailbox_checked_at: (deps.now?.() ?? new Date()).toISOString() }).eq("brand_id", s.brand_id);
      if (inbound || sent.sent || sent.followedUp || sent.closed) log.info("ugc mail run", { brand: s.brand_id, inbound, ...sent });
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      log.warn("ugc mailbox failed", { brand: s.brand_id, error: message });
      await deps.db.from("ugc_settings").update({ mailbox_status: "error", mailbox_error: message.slice(0, 500), mailbox_checked_at: new Date().toISOString() }).eq("brand_id", s.brand_id);
    } finally {
      await client.close();
    }
  }
  return { type: "done" };
}

export function isLoginRejected(s: { mailbox_status: string; mailbox_error: string | null }): boolean {
  return s.mailbox_status === "error" && /invalid login|\b535\b|authenticationfailed|authentication failed|invalid credentials|username and password not accepted|application-specific password required/i.test(s.mailbox_error ?? "");
}

/** Which creator an inbound message is about, if any. Pure; exported for tests. */
export function inboundCreatorId(m: InboundMail, kind: ReturnType<typeof classifyUgcInbound>, byAddress: (address: string) => string | null): string | null {
  return ugcCreatorIdIn(`${m.inReplyTo} ${m.references}`) ?? (kind === "bounce" ? ugcCreatorIdIn(m.text) : null) ?? (kind === "bounce" ? null : byAddress(m.fromAddress));
}

async function readInbox(deps: UgcDeps, s: SettingsRow, client: MailClient): Promise<number> {
  const { db } = deps;
  const { messages, cursor } = await client.fetchSince({ uidvalidity: s.imap_uidvalidity, lastUid: s.imap_last_uid }, 100);
  let matched = 0;
  if (messages.length > 0) {
    const addresses = [...new Set(messages.map((m) => m.fromAddress).filter(Boolean))];
    const known = addresses.length
      ? (must(
          await db.from("ugc_creators").select("id, contact_email, last_sent_at").eq("brand_id", s.brand_id).in("contact_email", addresses).in("status", REPLYABLE).order("last_sent_at", { ascending: false }),
          "ugc_creators",
        ) as { id: string; contact_email: string }[])
      : [];
    const byAddress = (a: string) => known.find((k) => k.contact_email === a)?.id ?? null;

    for (const m of messages) {
      const kind = classifyUgcInbound({ from: m.from, subject: m.subject, text: m.text, autoSubmitted: m.autoSubmitted });
      const creatorId = inboundCreatorId(m, kind, byAddress);
      if (!creatorId) continue;
      const creator = must(await db.from("ugc_creators").select("id, status").eq("id", creatorId).eq("brand_id", s.brand_id).maybeSingle(), "ugc_creators") as
        | { id: string; status: UgcStatus }
        | null;
      if (!creator) continue;
      if (m.messageId) {
        const { data: seen } = await db.from("ugc_messages").select("id").eq("creator_id", creator.id).eq("direction", "in").eq("message_id", m.messageId).limit(1);
        if (seen && seen.length > 0) continue;
      }
      matched++;
      const body = (kind === "bounce" ? m.text : stripQuoted(m.text)).slice(0, 4000);
      const msgKind = kind === "opt_out" ? "opt_out" : kind === "bounce" ? "bounce" : kind === "auto_reply" ? "auto_reply" : "reply";
      await db.from("ugc_messages").insert({ brand_id: s.brand_id, creator_id: creator.id, direction: "in", kind: msgKind, subject: m.subject.slice(0, 300), body, message_id: m.messageId });

      const contacted = UGC_CONTACTED.includes(creator.status);
      const at = (deps.now?.() ?? new Date()).toISOString();
      if (kind === "bounce") {
        if (contacted) await db.from("ugc_creators").update({ status: "bounced", next_action_at: null, last_error: "The email bounced: the address doesn't work." }).eq("id", creator.id);
      } else if (kind === "opt_out") {
        await db.from("ugc_creators").update({ status: "declined", next_action_at: null, replied_at: at, last_reply: body.slice(0, 1000) }).eq("id", creator.id);
      } else if (kind === "reply") {
        const status = contacted || creator.status === "no_reply" ? "replied" : creator.status;
        await db.from("ugc_creators").update({ status, next_action_at: null, replied_at: at, last_reply: body.slice(0, 1000) }).eq("id", creator.id);
      }
    }
  }
  await db.from("ugc_settings").update({ imap_uidvalidity: cursor.uidvalidity, imap_last_uid: cursor.lastUid }).eq("brand_id", s.brand_id);
  return matched;
}

/** Statuses meaning "this address was already contacted (or asked us to stop)". */
const ALREADY: UgcStatus[] = ["dm_sent", "sent", "follow_up_1", "follow_up_2", "replied", "negotiating", "hired", "declined", "no_reply", "bounced"];

async function sendDue(deps: UgcDeps, s: SettingsRow, client: MailClient) {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const counts = { sent: 0, followedUp: 0, closed: 0 };
  const { count } = await db
    .from("ugc_messages")
    .select("id", { count: "exact", head: true })
    .eq("brand_id", s.brand_id)
    .eq("direction", "out")
    .gte("created_at", new Date(now.getTime() - 86_400_000).toISOString());
  let budget = Math.min(UGC_SEND_PER_RUN, s.daily_limit - (count ?? 0));
  const brief = s.brief ?? {};

  // Follow-ups and give-ups that are due.
  const due = must(
    await db.from("ugc_creators").select("*").eq("brand_id", s.brand_id).in("status", UGC_CONTACTED).lte("next_action_at", now.toISOString()).order("next_action_at").limit(25),
    "ugc_creators",
  ) as CreatorRow[];
  for (const c of due) {
    const step = ugcNextStep(c.status, new Date(c.last_sent_at ?? now));
    if (!step) continue;
    const body = step.step === "follow_up_1" ? c.follow_up_1_body : step.step === "follow_up_2" ? c.follow_up_2_body : null;
    if (step.step === "no_reply" || !body?.trim() || !c.contact_email) {
      await db.from("ugc_creators").update({ status: "no_reply", next_action_at: null }).eq("id", c.id).eq("status", c.status);
      counts.closed++;
      continue;
    }
    if (budget <= 0) break;
    const ok = await sendOne(deps, s, client, c, step.step, {
      subject: ugcFollowUpSubject(c.email_subject ?? ""),
      text: ugcEmailText(body, brief),
      inReplyTo: c.last_message_id ?? undefined,
      references: [c.first_message_id, c.last_message_id].filter((x, i, a): x is string => !!x && a.indexOf(x) === i),
    });
    if (ok) {
      budget--;
      counts.followedUp++;
    }
  }

  // Approved first emails, oldest approval first.
  if (budget > 0) {
    const approved = must(
      await db.from("ugc_creators").select("*").eq("brand_id", s.brand_id).eq("status", "approved").order("approved_at").limit(budget + 10),
      "ugc_creators",
    ) as CreatorRow[];
    for (const c of approved) {
      if (budget <= 0) break;
      if (!c.contact_email || !c.email_subject || !c.email_body) continue;
      const { data: dup } = await db
        .from("ugc_creators")
        .select("handle, status")
        .eq("brand_id", s.brand_id)
        .eq("contact_email", c.contact_email)
        .neq("id", c.id)
        .in("status", ALREADY)
        .limit(1);
      if (dup && dup.length > 0) {
        const d = dup[0] as { handle: string; status: string };
        await db.from("ugc_creators").update({ status: "skipped", last_error: `Not sent: ${c.contact_email} was already contacted as @${d.handle} (${d.status}).` }).eq("id", c.id);
        continue;
      }
      const ok = await sendOne(deps, s, client, c, "offer", { subject: c.email_subject, text: ugcEmailText(c.email_body, brief) });
      if (ok) {
        budget--;
        counts.sent++;
      }
    }
  }
  return counts;
}

/**
 * Records the email as sent first, then sends it: a crash in between can lose an email but never
 * send one twice. A refused address marks the creator bounced; any other failure puts the creator
 * back and stops this mailbox's run (the error is shown on the UGC page).
 */
async function sendOne(
  deps: UgcDeps,
  s: SettingsRow,
  client: MailClient,
  c: CreatorRow,
  kind: UgcEmailKind,
  mail: { subject: string; text: string; inReplyTo?: string; references?: string[] },
): Promise<boolean> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const status: UgcStatus = kind === "offer" ? "sent" : kind;
  const messageId = ugcMessageId(c.id, kind, s.from_email, randomBytes(6).toString("hex"));
  const next = ugcNextStep(status, now);
  const { data: claimed, error } = await db
    .from("ugc_creators")
    .update({
      status,
      last_sent_at: now.toISOString(),
      last_message_id: messageId,
      ...(kind === "offer" ? { first_message_id: messageId } : {}),
      next_action_at: next?.at.toISOString() ?? null,
      last_error: null,
    })
    .eq("id", c.id)
    .eq("status", c.status)
    .select("id");
  if (error) throw new Error(`ugc_creators: ${error.message}`);
  if (!claimed || claimed.length === 0) return false; // changed meanwhile (e.g. a person un-approved it)

  try {
    await client.send({ to: c.contact_email!, subject: mail.subject, text: mail.text, messageId, inReplyTo: mail.inReplyTo, references: mail.references });
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    if (isRecipientRejected(e)) {
      await db.from("ugc_creators").update({ status: "bounced", next_action_at: null, last_error: `The mail server refused this address: ${message}`.slice(0, 500) }).eq("id", c.id);
      return false;
    }
    await db
      .from("ugc_creators")
      .update({
        status: c.status,
        last_sent_at: c.last_sent_at,
        last_message_id: c.last_message_id,
        first_message_id: c.first_message_id,
        next_action_at: c.next_action_at,
        last_error: `Couldn't send: ${message}`.slice(0, 500),
      })
      .eq("id", c.id);
    throw e;
  }
  await db.from("ugc_messages").insert({ brand_id: s.brand_id, creator_id: c.id, direction: "out", kind, subject: mail.subject, body: mail.text, message_id: messageId });
  return true;
}
