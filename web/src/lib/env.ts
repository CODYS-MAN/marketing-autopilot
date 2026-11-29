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
  igGraphVersion: () => process.env.IG_GRAPH_VERSION ?? "v27.0",
};
