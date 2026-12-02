import { type Account, COMMON_LOCALES } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { AccountSettingsForm, DisconnectButton } from "./account-form";

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const { supabase } = await requireBrand();
  const sp = await searchParams;
  const { data: accounts } = await supabase.from("accounts").select("*").order("created_at").returns<Account[]>();
  const timezones = Intl.supportedValuesOf("timeZone");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Accounts</h1>
          <p className="text-sm text-zinc-500">Each account has one locale and its own posting slots (in its timezone).</p>
        </div>
        <a href="/api/instagram/connect" className="btn-primary">Connect Instagram</a>
      </div>
      {typeof sp.connected === "string" && (
        <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">Connected @{sp.connected}. Set its locale and slots below.</p>
      )}
      {typeof sp.error === "string" && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{sp.error}</p>}

      {(accounts ?? []).length === 0 && (
        <div className="card text-sm text-zinc-500">
          No accounts yet. Each Instagram account must be a professional account owned by your business portfolio. In the
          Meta login, tick every account you want to connect (see docs/SETUP.md).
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
                <div className="font-medium">@{a.handle}</div>
                <div className="text-xs text-zinc-500">
                  {a.platform} · token{" "}
                  {!a.token_secret_id
                    ? "missing"
                    : a.token_expires_at
                      ? `expires ${new Date(a.token_expires_at).toISOString().slice(0, 10)}`
                      : "never expires"}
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
                href="/api/instagram/connect"
                className={a.status === "connected" ? "btn" : "btn-primary"}
                title="Sign in with Instagram again, e.g. after adding permissions in Meta. Posts and settings are kept."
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
