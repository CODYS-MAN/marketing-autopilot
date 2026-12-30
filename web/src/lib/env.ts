import "server-only";

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return v;
}

export const serverEnv = {
  supabaseUrl: () => req("NEXT_PUBLIC_SUPABASE_URL"),
  supabasePublishableKey: () => req("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
  /** Service role / secret key. Used only in route handlers & server actions that must touch tokens. */
  supabaseServiceKey: () => req("SUPABASE_SERVICE_ROLE_KEY"),
  appUrl: () => process.env.APP_URL ?? "http://localhost:3000",
  allowedEmails: () =>
    (process.env.ALLOWED_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  /** Meta app (App settings → Basic) and its Unified login configuration ID. */
  metaAppId: () => req("META_APP_ID"),
  metaAppSecret: () => req("META_APP_SECRET"),
  metaLoginConfigId: () => req("META_LOGIN_CONFIG_ID"),
  /**
   * A second login configuration of the same app, for competitor ads: a *user* token with ads_read.
   * Empty = the Ads page can't connect to Meta yet.
   */
  metaAdLibraryConfigId: () => process.env.META_ADLIB_LOGIN_CONFIG_ID ?? "",
  /**
   * A third login configuration, for paused drafts in the workspace's own ad account: a user token with
   * ads_management. Empty = plans show the setup to enter by hand.
   */
  metaAdsConfigId: () => process.env.META_ADS_LOGIN_CONFIG_ID ?? "",
  igGraphVersion: () => process.env.IG_GRAPH_VERSION ?? "v27.0",
  /** TikTok app (developers.tiktok.com → your app): Login Kit + Content Posting API. */
  tiktokClientKey: () => req("TIKTOK_CLIENT_KEY"),
  tiktokClientSecret: () => req("TIKTOK_CLIENT_SECRET"),
  tiktokConfigured: () => !!process.env.TIKTOK_CLIENT_KEY && !!process.env.TIKTOK_CLIENT_SECRET,
  /** "1" once the TikTok app passed TikTok's audit (until then only "Only me" posts). */
  tiktokAudited: () => process.env.TIKTOK_AUDITED === "1",
  /** Signs the /m/ media links TikTok pulls photos from (same value on the worker). */
  mediaProxySecret: () => process.env.MEDIA_PROXY_SECRET ?? "",
  /** TikTok's URL-prefix verification file, served at /m/<name>. */
  tiktokVerifyFile: () => process.env.TIKTOK_VERIFY_FILE ?? "",
  tiktokVerifyContent: () => process.env.TIKTOK_VERIFY_CONTENT ?? "",
};
