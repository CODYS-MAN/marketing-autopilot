import { type Account, COMMON_LOCALES } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { serverEnv } from "@/lib/env";
import { AccountSettingsForm, DisconnectButton } from "./account-form";

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const { supabase } = await requireBrand();
  const sp = await searchParams;
  const { data: accounts } = await supabase.from("accounts").select("*").order("created_at").returns<Account[]>();
  const timezones = Intl.supportedValuesOf("timeZone");
  const tiktokReady = serverEnv.tiktokConfigured();
  const audited = serverEnv.tiktokAudited();
  const connectUrl = (a: Account) => (a.platform === "tiktok" ? "/api/tiktok/connect" : "/api/instagram/connect");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Accounts</h1>
          <p className="text-sm text-zinc-500">Each account has one locale and its own posting slots (in its timezone).</p>
        </div>
        <div className="flex gap-2">
          <a href="/api/instagram/connect" className="btn-primary">Connect Instagram</a>
          {tiktokReady ? (
            <a href="/api/tiktok/connect" className="btn-primary">Connect TikTok</a>
          ) : (
            <span className="btn cursor-not-allowed opacity-60" title="Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET (see docs/SETUP.md → TikTok)">
              Connect TikTok
            </span>
          )}
        </div>
      </div>
      {tiktokReady && !audited && (accounts ?? []).some((a) => a.platform === "tiktok") && (
        <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">
          The TikTok app hasn&rsquo;t passed TikTok&rsquo;s audit yet, so posts sent with &ldquo;Post directly&rdquo; are published as &ldquo;Only
          me&rdquo; and the TikTok account must be private. After the audit, set TIKTOK_AUDITED=1. To use &ldquo;Send as draft&rdquo;,
          click Reconnect once on accounts you connected before drafts were added.
        </p>
      )}
      {typeof sp.connected === "string" && (
        <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">Connected @{sp.connected}. Set its locale and slots below.</p>
      )}
      {typeof sp.warning === "string" && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{sp.warning}</p>}
      {typeof sp.error === "string" && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{sp.error}</p>}

      {(accounts ?? []).length === 0 && (
        <div className="card text-sm text-zinc-500">
          No accounts yet. Each Instagram account must be a professional account owned by your business portfolio. In the
          Meta login, tick every account you want to connect. For TikTok, sign in to each TikTok account in turn (see
          docs/SETUP.md).
        </div>
      )}
      <datalist id="timezones">
        {timezones.map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
      <datalist id="locales">
        {COMMON_LOCALES.map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <div className="grid gap-4 md:grid-cols-2">
        {(accounts ?? []).map((a) => (
          <div key={a.id} className="card">
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">
                  @{a.handle}
                  {a.display_name && a.display_name !== a.handle && <span className="ml-1 text-sm font-normal text-zinc-500">{a.display_name}</span>}
                </div>
                <div className="text-xs text-zinc-500">
                  {a.platform === "tiktok" ? "TikTok" : "Instagram"} · {a.platform === "tiktok"
                    ? !a.token_secret_id
                      ? "login missing"
                      : a.refresh_expires_at
                        ? `login renews automatically (until ${new Date(a.refresh_expires_at).toISOString().slice(0, 10)} if unused)`
                        : "login stored"
                    : <>token{" "}
                      {!a.token_secret_id
                        ? "missing"
                        : a.token_expires_at
                          ? `expires ${new Date(a.token_expires_at).toISOString().slice(0, 10)}`
                          : "never expires"}</>}
                </div>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-xs ${
                  a.status === "connected" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"
                }`}
              >
                {a.status.replace("_", " ")}
              </span>
            </div>
            {a.last_error && <p className="mb-3 rounded bg-red-50 p-2 text-xs text-red-700">{a.last_error}</p>}
            <AccountSettingsForm account={a} />
            <div className="mt-3 flex gap-2 border-t border-zinc-100 pt-3">
              {/* Also for a working account: picks up permissions added in Meta, keeps its posts. */}
              <a
                href={connectUrl(a)}
                className={a.status === "connected" ? "btn" : "btn-primary"}
                title={`Sign in with ${a.platform === "tiktok" ? "TikTok" : "Instagram"} again. Posts and settings are kept.`}
              >
                Reconnect
              </a>
              {a.status !== "disconnected" && <DisconnectButton id={a.id} handle={a.handle} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
