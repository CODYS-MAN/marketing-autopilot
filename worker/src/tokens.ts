import type { Account } from "@ma/core";
import { audit, type Db } from "./db";

/** Warn this long before a token that has an expiry runs out. */
const WARN_BEFORE_MS = 7 * 24 * 3_600_000;

/**
 * refresh_ig_tokens (daily cron). Unified-login system-user tokens don't expire with the default
 * login configuration, and they can't be refreshed like the old 60-day Instagram Login tokens.
 * So this only checks tokens that do have an expiry: an expired one marks the account
 * needs_reauth, and one expiring within 7 days gets a warning on the account.
 */
export async function handleRefreshIgTokens(db: Db, now: Date = new Date()): Promise<{ expired: number; expiringSoon: number }> {
  const { data, error } = await db
    .from("accounts")
    .select("*")
    .eq("platform", "instagram")
    .in("status", ["connected", "error"])
    .not("token_expires_at", "is", null);
  if (error) throw new Error(`load accounts: ${error.message}`);
  let expired = 0;
  let expiringSoon = 0;
  for (const account of (data ?? []) as Account[]) {
    const expiresAt = new Date(account.token_expires_at!);
    if (expiresAt <= now) {
      await db.from("accounts").update({ status: "needs_reauth", last_error: "Token expired; reconnect Instagram" }).eq("id", account.id);
      await audit(db, { owner_id: account.owner_id, action: "token_expired", entity: "account", entity_id: account.id, data: {} });
      expired++;
    } else if (expiresAt.getTime() - now.getTime() < WARN_BEFORE_MS) {
      const day = expiresAt.toISOString().slice(0, 10);
      await db.from("accounts").update({ last_error: `Token expires on ${day}; reconnect Instagram before then` }).eq("id", account.id);
      expiringSoon++;
    }
  }
  return { expired, expiringSoon };
}
