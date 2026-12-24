import type { Account } from "@ma/core";
import { audit, type Db } from "../db";
import { withLock } from "../locks";
import { log } from "../log";
import { type TikTokApi, TikTokApiError } from "./api";

/** Refresh the 2-hour access token when it has less than this left. */
const ACCESS_MARGIN_MS = 10 * 60_000;
/** The daily job refreshes accounts whose 180-day refresh token ends within this. */
const REFRESH_WITHIN_MS = 30 * 86_400_000;

export class TikTokAuthError extends Error {}

type TokenAccount = Pick<Account, "id" | "owner_id" | "handle" | "token_expires_at"> & { refresh_expires_at?: string | null };

/** The stored access token, if it is still good for a while. */
async function storedToken(db: Db, accountId: string, expiresAt: string | null | undefined, now: Date): Promise<string | null> {
  if (!expiresAt || new Date(expiresAt).getTime() - now.getTime() <= ACCESS_MARGIN_MS) return null;
  const { data: token, error } = await db.rpc("get_account_token", { p_account_id: accountId });
  if (error) throw new Error(`read token: ${error.message}`);
  return (token as string | null) || null;
}

/** The same, going by what the database says now: another job, or the dashboard, may have refreshed it. */
async function newlyStoredToken(db: Db, accountId: string, now: Date): Promise<string | null> {
  const { data, error } = await db.from("accounts").select("token_expires_at").eq("id", accountId).maybeSingle<{ token_expires_at: string | null }>();
  if (error) throw new Error(`read account: ${error.message}`);
  return storedToken(db, accountId, data?.token_expires_at, now);
}

const lockOf = (accountId: string) => `tiktok-login:${accountId}`;

/** Call with the account's lock held. Refresh now and store both new tokens (the old refresh token stops working). */
export async function refreshTikTokTokens(db: Db, api: TikTokApi, account: TokenAccount, now: Date = new Date()): Promise<string> {
  const { data: refreshToken, error } = await db.rpc("get_account_refresh_token", { p_account_id: account.id });
  if (error) throw new Error(`read refresh token: ${error.message}`);
  if (!refreshToken) throw new TikTokAuthError("No TikTok refresh token stored; reconnect the TikTok account");
  let t;
  try {
    t = await api.refresh(refreshToken as string);
  } catch (e) {
    if (e instanceof TikTokApiError && (e.code === "invalid_grant" || e.status === 400 || e.status === 401)) {
      // The dashboard may have used the same refresh token a moment earlier: then its new login is stored.
      const token = await newlyStoredToken(db, account.id, now);
      if (token) return token;
      throw new TikTokAuthError(`TikTok refused to refresh the login (${e.message}); reconnect the TikTok account`);
    }
    throw e;
  }
  const { error: storeErr } = await db.rpc("store_account_tokens", {
    p_account_id: account.id,
    p_token: t.access_token,
    p_expires_at: new Date(now.getTime() + t.expires_in * 1000).toISOString(),
    p_refresh_token: t.refresh_token,
    p_refresh_expires_at: new Date(now.getTime() + t.refresh_expires_in * 1000).toISOString(),
  });
  // TikTok already rotated the refresh token: losing the new one would lock the account out.
  if (storeErr) {
    log.error("storing rotated TikTok tokens failed", { account: account.id, error: storeErr.message });
    throw new Error(`store TikTok tokens: ${storeErr.message}`);
  }
  return t.access_token;
}

/** A usable access token, refreshed first if it is about to expire. */
export async function tiktokAccessToken(db: Db, api: TikTokApi, account: TokenAccount, now: Date = new Date()): Promise<string> {
  const token = await storedToken(db, account.id, account.token_expires_at, now);
  if (token) return token;
  // Each refresh replaces the refresh token, so two at once would disconnect the account.
  return withLock(lockOf(account.id), async () => (await newlyStoredToken(db, account.id, now)) ?? refreshTikTokTokens(db, api, account, now));
}

/**
 * refresh_tiktok_tokens (daily): TikTok refresh tokens last 180 days, and each refresh issues a new
 * one. Refreshing accounts whose refresh token ends within 30 days keeps them connected for as long
 * as they're in use; a refused refresh marks the account needs_reauth.
 */
export async function handleRefreshTikTokTokens(db: Db, api: TikTokApi, now: Date = new Date()): Promise<{ refreshed: number; failed: number }> {
  const { data, error } = await db
    .from("accounts")
    .select("id, owner_id, handle, token_expires_at, refresh_expires_at")
    .eq("platform", "tiktok")
    .in("status", ["connected", "error"]);
  if (error) throw new Error(`load accounts: ${error.message}`);
  let refreshed = 0;
  let failed = 0;
  for (const a of (data ?? []) as TokenAccount[]) {
    const ends = a.refresh_expires_at ? new Date(a.refresh_expires_at).getTime() : 0;
    if (ends - now.getTime() > REFRESH_WITHIN_MS) continue;
    try {
      await withLock(lockOf(a.id), () => refreshTikTokTokens(db, api, a, now));
      await db.from("accounts").update({ last_error: null }).eq("id", a.id);
      refreshed++;
    } catch (e) {
      failed++;
      const message = (e as Error).message;
      if (e instanceof TikTokAuthError) {
        await db.from("accounts").update({ status: "needs_reauth", last_error: message }).eq("id", a.id);
        await audit(db, { owner_id: a.owner_id, action: "token_expired", entity: "account", entity_id: a.id, data: {} });
      } else {
        log.warn("TikTok token refresh failed; will retry tomorrow", { account: a.handle, error: message });
      }
    }
  }
  return { refreshed, failed };
}
