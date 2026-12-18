import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed, expiring links to files in the private `media` bucket, served by the dashboard at
 * /m/<token>.jpg. TikTok photo posts can only be pulled from a domain or URL prefix verified for
 * the TikTok app, which Supabase Storage URLs can't be; the dashboard's /m/ prefix can.
 * Server-only (Node crypto): import from "@ma/core/media-token", never from client code.
 */

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signMediaToken(path: string, expiresAt: Date, secret: string): string {
  if (!secret) throw new Error("MEDIA_PROXY_SECRET is not set");
  const payload = b64(JSON.stringify({ p: path, e: Math.floor(expiresAt.getTime() / 1000) }));
  const sig = b64(createHmac("sha256", secret).update(payload).digest());
  return `${payload}.${sig}`;
}

/** The storage path, or null if the token is malformed, tampered with or expired. */
export function verifyMediaToken(token: string, secret: string, now: Date = new Date()): string | null {
  if (!secret) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const { p, e } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { p?: unknown; e?: unknown };
    if (typeof p !== "string" || typeof e !== "number" || e * 1000 < now.getTime()) return null;
    if (p.includes("..") || p.startsWith("/")) return null;
    return p;
  } catch {
    return null;
  }
}

/** Full URL for TikTok: <base>/<token>.<ext> (base like https://example.netlify.app/m). */
export function mediaProxyUrl(base: string, path: string, expiresAt: Date, secret: string): string {
  const ext = (path.split(".").pop() ?? "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  return `${base.replace(/\/+$/, "")}/${signMediaToken(path, expiresAt, secret)}.${ext}`;
}
