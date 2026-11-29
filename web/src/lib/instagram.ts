import "server-only";
import { serverEnv } from "./env";

/**
 * Instagram API with Unified login. Since late 2026 it is the only Instagram setup Meta offers
 * new apps ("API setup with Instagram login" is gone). It runs on Facebook Login for Business:
 * - the login dialog takes the app's configuration ID instead of scopes;
 * - the person picks a business portfolio and the Instagram accounts to share;
 * - the code exchange returns a Business Integration System User token. The token belongs to
 *   that portfolio, never expires with the default configuration, and is used on
 *   graph.facebook.com with the Instagram account ID.
 * One login can share several Instagram accounts (e.g. one per language); each one is connected.
 */

const graphUrl = (path: string) => new URL(`https://graph.facebook.com/${serverEnv.igGraphVersion()}${path}`);

export function redirectUri(): string {
  return `${serverEnv.appUrl()}/api/instagram/callback`;
}

export function authorizeUrl(state: string): string {
  const u = new URL(`https://www.facebook.com/${serverEnv.igGraphVersion()}/dialog/oauth`);
  u.searchParams.set("client_id", serverEnv.metaAppId());
  u.searchParams.set("config_id", serverEnv.metaLoginConfigId());
  u.searchParams.set("redirect_uri", redirectUri());
  // System-user tokens are only issued through the authorization-code grant.
  u.searchParams.set("response_type", "code");
  u.searchParams.set("override_default_response_type", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

async function json<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || body.error) {
    const err = (body.error as Record<string, unknown> | undefined) ?? body;
    throw new Error(`${what} failed: ${String(err.error_user_msg ?? err.message ?? res.status)}`);
  }
  return body as T;
}

export interface SharedIgAccount {
  igUserId: string;
  username: string;
}

/** code → system-user token → the Instagram accounts the person shared. */
export async function exchangeCode(code: string): Promise<{ token: string; expiresAt: Date | null; accounts: SharedIgAccount[] }> {
  const tokenUrl = graphUrl("/oauth/access_token");
  tokenUrl.searchParams.set("client_id", serverEnv.metaAppId());
  tokenUrl.searchParams.set("client_secret", serverEnv.metaAppSecret());
  tokenUrl.searchParams.set("redirect_uri", redirectUri());
  tokenUrl.searchParams.set("code", code);
  const tok = await json<{ access_token?: string; expires_in?: number }>(await fetch(tokenUrl), "Code exchange");
  if (!tok.access_token) throw new Error("Code exchange returned no token");

  const listUrl = graphUrl("/me/assigned_instagram_accounts");
  listUrl.searchParams.set("fields", "id,username");
  listUrl.searchParams.set("limit", "100");
  listUrl.searchParams.set("access_token", tok.access_token);
  const list = await json<{ data?: { id: string | number; username?: string }[] }>(await fetch(listUrl), "Instagram account lookup");
  const accounts = (list.data ?? []).map((a) => ({ igUserId: String(a.id), username: a.username ?? String(a.id) }));
  if (accounts.length === 0) {
    throw new Error("No Instagram account was shared. Connect again and tick your Instagram account(s) when Meta asks which assets to share.");
  }
  return {
    token: tok.access_token,
    // No expires_in (or 0) means a non-expiring system-user token.
    expiresAt: tok.expires_in ? new Date(Date.now() + tok.expires_in * 1000) : null,
    accounts,
  };
}
