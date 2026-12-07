import { classifyUgcInbound } from "@ma/core";
import { describe, expect, it } from "vitest";
import { inboundCreatorId, isLoginRejected } from "./handlers";
import type { InboundMail } from "./mail";

const id = "0b4c3a52-3a4b-4a8c-9d2e-1f2a3b4c5d6e";
const mail = (p: Partial<InboundMail>): InboundMail => ({ uid: 1, messageId: null, from: "", fromAddress: "", subject: "", text: "", inReplyTo: "", references: "", autoSubmitted: null, ...p });
const kind = (m: InboundMail) => classifyUgcInbound(m);

describe("inboundCreatorId", () => {
  it("prefers our Message-ID in the thread headers", () => {
    const m = mail({ fromAddress: "x@y.co", inReplyTo: `<ugc.${id}.offer.abc@brand.com>` });
    expect(inboundCreatorId(m, kind(m), () => "other")).toBe(id);
  });
  it("falls back to the sender's address for replies", () => {
    const m = mail({ fromAddress: "x@y.co", subject: "Hi", text: "Interested!" });
    expect(inboundCreatorId(m, kind(m), (a) => (a === "x@y.co" ? "by-address" : null))).toBe("by-address");
  });
  it("finds bounces by the Message-ID quoted in the body, never by address", () => {
    const b = mail({ from: "Mail Delivery Subsystem <mailer-daemon@x.co>", fromAddress: "mailer-daemon@x.co", subject: "Undeliverable", text: `Message-ID: <ugc.${id}.follow_up_1.zz@brand.com>` });
    expect(inboundCreatorId(b, kind(b), () => "by-address")).toBe(id);
    const unknown = mail({ from: "postmaster@x.co", fromAddress: "postmaster@x.co", subject: "Undeliverable", text: "no ids here" });
    expect(inboundCreatorId(unknown, kind(unknown), () => "by-address")).toBeNull();
  });
});

describe("isLoginRejected", () => {
  it("stops retrying a mailbox whose password was refused, but not other errors", () => {
    expect(isLoginRejected({ mailbox_status: "error", mailbox_error: "Invalid login: 535-5.7.8 Username and Password not accepted" })).toBe(true);
    expect(isLoginRejected({ mailbox_status: "error", mailbox_error: "Command failed: AUTHENTICATIONFAILED" })).toBe(true);
    expect(isLoginRejected({ mailbox_status: "error", mailbox_error: "connect ETIMEDOUT 1.2.3.4:465" })).toBe(false);
    expect(isLoginRejected({ mailbox_status: "connected", mailbox_error: null })).toBe(false);
  });
});
