import "server-only";
import { serverEnv } from "./env";

/** Instagram API with Instagram Login — OAuth for Business/Creator accounts. */
export const IG_SCOPES = ["instagram_business_basic", "instagram_business_content_publish"];

export function redirectUri(): string {
  return `${serverEnv.appUrl()}/api/instagram/callback`;
}

export function authorizeUrl(state: string): string {
  const u = new URL("https://www.instagram.com/oauth/authorize");
  u.searchParams.set("enable_fb_login", "0");
  u.searchParams.set("force_reauth", "true");
  u.searchParams.set("client_id", serverEnv.igAppId());
  u.searchParams.set("redirect_uri", redirectUri());
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", IG_SCOPES.join(","));
  u.searchParams.set("state", state);
  return u.toString();
}

async function json<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || body.error || body.error_type) {
    const err = (body.error as Record<string, unknown> | undefined) ?? body;
    throw new Error(`${what} failed: ${String(err.error_message ?? err.message ?? res.status)}`);
  }
  return body as T;
}

/** code → short-lived token → long-lived (60 day) token → profile. */
export async function exchangeCode(code: string) {
  const form = new URLSearchParams({
    client_id: serverEnv.igAppId(),
    client_secret: serverEnv.igAppSecret(),
    grant_type: "authorization_code",
    redirect_uri: redirectUri(),
    code: code.replace(/#_$/, ""),
  });
  const short = await json<{ access_token?: string; data?: { access_token: string }[] }>(
    await fetch("https://api.instagram.com/oauth/access_token", { method: "POST", body: form }),
    "Code exchange",
  );
  const shortToken = short.access_token ?? short.data?.[0]?.access_token;
  if (!shortToken) throw new Error("Code exchange returned no token");

  const longUrl = new URL("https://graph.instagram.com/access_token");
  longUrl.searchParams.set("grant_type", "ig_exchange_token");
  longUrl.searchParams.set("client_secret", serverEnv.igAppSecret());
  longUrl.searchParams.set("access_token", shortToken);
  const long = await json<{ access_token: string; expires_in: number }>(await fetch(longUrl), "Long-lived token exchange");

  const meUrl = new URL(`https://graph.instagram.com/${serverEnv.igGraphVersion()}/me`);
  meUrl.searchParams.set("fields", "user_id,username,account_type");
  meUrl.searchParams.set("access_token", long.access_token);
  const me = await json<{ id: string; user_id?: string | number; username: string; account_type?: string }>(
    await fetch(meUrl),
    "Profile lookup",
  );
  return {
    token: long.access_token,
    expiresAt: new Date(Date.now() + long.expires_in * 1000),
    igUserId: String(me.user_id ?? me.id),
    username: me.username,
    accountType: me.account_type ?? null,
  };
}
