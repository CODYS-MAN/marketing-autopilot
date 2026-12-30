import "server-only";
import type { AdsConnection } from "@ma/core";
import { serverEnv } from "./env";

/**
 * Login for Meta's Ad Library API. It takes the token of a person who confirmed their identity at
 * facebook.com/ID, so unlike the Instagram login this one asks for a *user* token (its own login
 * configuration, permission ads_read). Such a token lasts about 60 days and can't be renewed in the
 * background: the person signs in again.
 *
 * The login for paused drafts in the workspace's own ad account works the same way, with a login
 * configuration of its own, so that reading competitors' ads never needs the right to change anything.
 */

export const redirectUri = () => `${serverEnv.appUrl()}/api/ads/meta/callback`;

export function authorizeUrl(state: string, kind: AdsConnection["kind"]): string {
  const configId = kind === "meta_ads" ? serverEnv.metaAdsConfigId() : serverEnv.metaAdLibraryConfigId();
  if (!configId) throw new Error(`${kind === "meta_ads" ? "META_ADS_LOGIN_CONFIG_ID" : "META_ADLIB_LOGIN_CONFIG_ID"} is not set (see docs/SETUP.md → Ads)`);
  const u = new URL(`https://www.facebook.com/${serverEnv.igGraphVersion()}/dialog/oauth`);
  u.searchParams.set("client_id", serverEnv.metaAppId());
  u.searchParams.set("config_id", configId);
  u.searchParams.set("redirect_uri", redirectUri());
  u.searchParams.set("response_type", "code");
  u.searchParams.set("override_default_response_type", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

async function token(params: Record<string, string>, what: string): Promise<{ access_token: string; expires_in?: number }> {
  const u = new URL(`https://graph.facebook.com/${serverEnv.igGraphVersion()}/oauth/access_token`);
  for (const [k, v] of Object.entries({ client_id: serverEnv.metaAppId(), client_secret: serverEnv.metaAppSecret(), ...params })) u.searchParams.set(k, v);
  let body: { access_token?: string; expires_in?: number; error?: { message?: string } };
  try {
    body = await (await fetch(u, { signal: AbortSignal.timeout(30_000) })).json();
  } catch {
    // Not the error itself: it can contain the address with the app secret.
    throw new Error(`${what} failed: Meta didn't answer. Try again.`);
  }
  if (!body.access_token) throw new Error(`${what} failed: ${body.error?.message ?? "Meta returned no token"}`);
  return { access_token: body.access_token, expires_in: body.expires_in };
}

/** code → short-lived token → token for about 60 days. */
export async function exchangeCode(code: string): Promise<{ token: string; expiresAt: Date | null }> {
  const short = await token({ redirect_uri: redirectUri(), code }, "Meta login");
  const long = await token({ grant_type: "fb_exchange_token", fb_exchange_token: short.access_token }, "Extending the Meta login");
  return { token: long.access_token, expiresAt: long.expires_in ? new Date(Date.now() + long.expires_in * 1000) : null };
}
