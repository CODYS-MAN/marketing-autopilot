import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer, { type Transporter } from "nodemailer";

/** A brand's outreach mailbox (app password; SMTP to send, IMAP to read replies). */
export interface MailboxConfig {
  from_name: string;
  from_email: string;
  username: string;
  password: string;
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  messageId: string;
  inReplyTo?: string;
  references?: string[];
}

export interface InboundMail {
  uid: number;
  messageId: string | null;
  from: string;
  fromAddress: string;
  subject: string;
  text: string;
  inReplyTo: string;
  references: string;
  autoSubmitted: string | null;
}

export interface InboxCursor {
  uidvalidity: number | null;
  lastUid: number | null;
}

export interface MailClient {
  send(mail: OutgoingMail): Promise<void>;
  /**
   * Inbox messages newer than the cursor (at most `max`). The first time, or when the mailbox was
   * rebuilt (UIDVALIDITY changed), it returns nothing and a cursor at the current end: old mail
   * is never treated as replies.
   */
  fetchSince(cursor: InboxCursor, max: number): Promise<{ messages: InboundMail[]; cursor: { uidvalidity: number; lastUid: number } }>;
  close(): Promise<void>;
}

export type MailClientFactory = (cfg: MailboxConfig) => MailClient;

/** SMTP refused this recipient for good (bad address), as opposed to a mailbox/login problem. */
export function isRecipientRejected(e: unknown): boolean {
  const err = e as { responseCode?: number; command?: string; code?: string };
  return err.code === "EENVELOPE" || (typeof err.responseCode === "number" && err.responseCode >= 550 && err.responseCode < 560 && err.command === "RCPT TO");
}

export const realMailClient: MailClientFactory = (cfg) => {
  let transport: Transporter | null = null;
  let imap: ImapFlow | null = null;
  return {
    async send(m) {
      transport ??= nodemailer.createTransport({
        host: cfg.smtp_host,
        port: cfg.smtp_port,
        secure: cfg.smtp_port === 465,
        auth: { user: cfg.username, pass: cfg.password },
        connectionTimeout: 20_000,
        greetingTimeout: 20_000,
        socketTimeout: 60_000,
      });
      await transport.sendMail({
        from: { name: cfg.from_name || cfg.from_email, address: cfg.from_email },
        to: m.to,
        subject: m.subject,
        text: m.text,
        messageId: m.messageId,
        inReplyTo: m.inReplyTo,
        references: m.references,
        headers: { "List-Unsubscribe": `<mailto:${cfg.from_email}?subject=unsubscribe>` },
      });
    },

    async fetchSince(cursor, max) {
      imap = new ImapFlow({
        host: cfg.imap_host,
        port: cfg.imap_port,
        secure: cfg.imap_port === 993,
        auth: { user: cfg.username, pass: cfg.password },
        logger: false,
      });
      await imap.connect();
      const lock = await imap.getMailboxLock("INBOX");
      try {
        const box = imap.mailbox;
        if (!box) throw new Error("Couldn't open INBOX");
        const uidvalidity = Number(box.uidValidity);
        const end = Math.max(0, (box.uidNext ?? 1) - 1);
        if (cursor.uidvalidity !== uidvalidity || cursor.lastUid == null) return { messages: [], cursor: { uidvalidity, lastUid: end } };
        if (end <= cursor.lastUid) return { messages: [], cursor: { uidvalidity, lastUid: cursor.lastUid } };

        const messages: InboundMail[] = [];
        let lastUid = cursor.lastUid;
        for await (const msg of imap.fetch(`${cursor.lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
          // "n:*" always includes the newest message, even when it's older than n.
          if (msg.uid <= cursor.lastUid) continue;
          if (messages.length >= max) break;
          lastUid = Math.max(lastUid, msg.uid);
          if (!msg.source || msg.source.length > 2_000_000) continue;
          const p = await simpleParser(msg.source, { skipHtmlToText: false, skipImageLinks: true });
          const from = p.from?.value[0];
          const header = (name: string) => {
            const v = p.headers.get(name);
            return typeof v === "string" ? v : Array.isArray(v) ? v.join(" ") : "";
          };
          messages.push({
            uid: msg.uid,
            messageId: p.messageId ?? null,
            from: p.from?.text ?? "",
            fromAddress: (from?.address ?? "").toLowerCase(),
            subject: p.subject ?? "",
            text: (p.text ?? "").slice(0, 50_000),
            inReplyTo: p.inReplyTo ?? "",
            references: Array.isArray(p.references) ? p.references.join(" ") : (p.references ?? ""),
            autoSubmitted: header("auto-submitted") || null,
          });
        }
        return { messages, cursor: { uidvalidity, lastUid } };
      } finally {
        lock.release();
      }
    },

    async close() {
      transport?.close();
      if (imap) await imap.logout().catch(() => undefined);
    },
  };
};
