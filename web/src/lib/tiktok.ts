import "server-only";
import type { Account, TikTokCreatorInfo } from "@ma/core";
import { serverEnv } from "./env";
import { createAdminClient } from "./supabase/server";

/**
 * TikTok Login Kit (web) and the creator-info call the review queue needs. Tokens never reach the
 * browser: the callback stores them in Vault, and the review panel reads creator info server-side.
 * Access tokens last 2 hours; refresh tokens 180 days and rotate on every refresh.
 */

// TIKTOK_API_BASE only for local tests against a fake TikTok server.
const API = process.env.TIKTOK_API_BASE ?? "https://open.tiktokapis.com/v2";
export const TIKTOK_SCOPES = ["user.info.basic", "user.info.profile", "user.info.stats", "video.publish", "video.upload", "video.list"];

export function redirectUri(): string {
  return `${serverEnv.appUrl()}/api/tiktok/callback`;
}

export function authorizeUrl(state: string): string {
  const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
  u.searchParams.set("client_key", serverEnv.tiktokClientKey());
  u.searchParams.set("scope", TIKTOK_SCOPES.join(","));
  u.searchParams.set("response_type", "code");
  u.searchParams.set("redirect_uri", redirectUri());
  u.searchParams.set("state", state);
  return u.toString();
}

async function json<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.error === "string") throw new Error(`${what} failed: ${String(body.error_description ?? body.error)}`);
  const err = body.error as { code?: string; message?: string } | undefined;
  if (!res.ok || (err?.code && err.code !== "ok")) throw new Error(`${what} failed: ${err?.message || err?.code || `HTTP ${res.status}`}`);
  return (body.data ?? body) as T;
}

export interface TikTokTokens {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  open_id: string;
  scope: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TikTokTokens> {
  const res = await fetch(`${API}/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: serverEnv.tiktokClientKey(), client_secret: serverEnv.tiktokClientSecret(), ...params }),
  });
  return json<TikTokTokens>(res, "TikTok token request");
}

export function exchangeCode(code: string): Promise<TikTokTokens> {
  return tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri() });
}

export async function userInfo(token: string): Promise<{ open_id: string; username: string; display_name: string }> {
  const res = await fetch(`${API}/user/info/?fields=open_id,username,display_name`, { headers: { Authorization: `Bearer ${token}` } });
  const d = await json<{ user: { open_id: string; username?: string; display_name?: string } }>(res, "TikTok profile lookup");
  return { open_id: d.user.open_id, username: d.user.username || d.user.display_name || d.user.open_id, display_name: d.user.display_name ?? "" };
}

/** Store a fresh pair of tokens for an account (service role; Vault). */
export async function storeTokens(accountId: string, t: TikTokTokens, now = new Date()) {
  const { error } = await createAdminClient().rpc("store_account_tokens", {
    p_account_id: accountId,
    p_token: t.access_token,
    p_expires_at: new Date(now.getTime() + t.expires_in * 1000).toISOString(),
    p_refresh_token: t.refresh_token,
    p_refresh_expires_at: new Date(now.getTime() + t.refresh_expires_in * 1000).toISOString(),
  });
  if (error) throw new Error(`store TikTok tokens: ${error.message}`);
}

/** A usable access token for the account, refreshed (and the rotated refresh token stored) when needed. */
async function accessToken(account: Pick<Account, "id" | "token_expires_at">): Promise<string> {
  const admin = createAdminClient();
  const expires = account.token_expires_at ? new Date(account.token_expires_at).getTime() : 0;
  if (expires - Date.now() > 10 * 60_000) {
    const { data } = await admin.rpc("get_account_token", { p_account_id: account.id });
    if (data) return data as string;
  }
  const { data: refresh } = await admin.rpc("get_account_refresh_token", { p_account_id: account.id });
  if (!refresh) throw new Error("No TikTok login stored; reconnect the TikTok account.");
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh as string });
  await storeTokens(account.id, t);
  return t.access_token;
}

/** What TikTok lets this creator do right now (privacy options, disabled interactions, max video length). */
export async function creatorInfo(account: Pick<Account, "id" | "token_expires_at">): Promise<TikTokCreatorInfo> {
  const token = await accessToken(account);
  const res = await fetch(`${API}/post/publish/creator_info/query/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: "{}",
  });
  return json<TikTokCreatorInfo>(res, "TikTok creator info");
}

export async function revoke(token: string): Promise<void> {
  await fetch(`${API}/oauth/revoke/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: serverEnv.tiktokClientKey(), client_secret: serverEnv.tiktokClientSecret(), token }),
  }).catch(() => undefined);
}
