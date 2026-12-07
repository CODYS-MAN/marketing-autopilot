import "server-only";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";

export interface MailboxLogin {
  username: string;
  password: string;
  smtp_host: string;
  smtp_port: number;
  imap_host: string;
  imap_port: number;
}

/** Logs in to SMTP and IMAP without sending anything. Returns a readable problem, or null. */
export async function testMailbox(m: MailboxLogin): Promise<string | null> {
  try {
    const t = nodemailer.createTransport({
      host: m.smtp_host,
      port: m.smtp_port,
      secure: m.smtp_port === 465,
      auth: { user: m.username, pass: m.password },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
    });
    await t.verify();
    t.close();
  } catch (e) {
    return `Sending (SMTP ${m.smtp_host}:${m.smtp_port}) failed: ${(e as Error).message}`;
  }
  const imap = new ImapFlow({
    host: m.imap_host,
    port: m.imap_port,
    secure: m.imap_port === 993,
    auth: { user: m.username, pass: m.password },
    logger: false,
  });
  try {
    await imap.connect();
    await imap.mailboxOpen("INBOX", { readOnly: true });
  } catch (e) {
    return `Reading replies (IMAP ${m.imap_host}:${m.imap_port}) failed: ${(e as Error).message}`;
  } finally {
    await imap.logout().catch(() => undefined);
  }
  return null;
}
