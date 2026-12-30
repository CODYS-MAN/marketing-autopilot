import { type AdsConnection, META_LIBRARY_COVERAGE } from "@ma/core";
import type { requireBrand } from "@/lib/auth";
import { isOwner } from "@/lib/ads";
import { serverEnv } from "@/lib/env";
import { SubmitButton } from "@/components/submit-button";
import { disconnectMeta } from "./actions";
import { day, time } from "./format";

type Ctx = Awaited<ReturnType<typeof requireBrand>>;

/** meta_ad_library reads competitors' ads; meta_ads creates paused drafts in the workspace's own account. */
export async function loadConnection(ctx: Ctx, kind: AdsConnection["kind"] = "meta_ad_library"): Promise<AdsConnection | null> {
  const { data, error } = await ctx.supabase
    .from("ads_connections")
    .select("id, brand_id, kind, status, expires_at, last_error, rate_limited_until")
    .eq("brand_id", ctx.brand.id)
    .eq("kind", kind)
    .maybeSingle<AdsConnection>();
  if (error) throw new Error(error.message);
  return data;
}

const WARN_DAYS = 7;

/** The state of the Meta login, and what to do about it. */
export async function ConnectionNotice({ ctx, connection: c, manage = false }: { ctx: Ctx; connection: AdsConnection | null; manage?: boolean }) {
  const owner = await isOwner(ctx);
  const ready = !!serverEnv.metaAdLibraryConfigId();
  // eslint-disable-next-line react-hooks/purity -- a server component: rendered once per request
  const now = Date.now();
  const expires = c?.expires_at ? new Date(c.expires_at).getTime() : null;
  const expired = c?.status === "needs_reauth" || (expires !== null && expires <= now);
  const soon = !expired && expires !== null && expires - now < WARN_DAYS * 86_400_000;
  const limited = !!c && !expired && !!c.rate_limited_until && new Date(c.rate_limited_until).getTime() > now;
  const button = (label: string, primary: boolean) =>
    !owner ? (
      <span className="text-zinc-500">Ask an owner of the workspace to connect it.</span>
    ) : ready ? (
      <a href="/api/ads/meta/connect" className={primary ? "btn-primary" : "btn"}>{label}</a>
    ) : (
      <span className="btn cursor-not-allowed opacity-60" title="Add META_ADLIB_LOGIN_CONFIG_ID (see docs/SETUP.md → Ads)">{label}</span>
    );

  if (!c) {
    return (
      <section className="card flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="max-w-3xl">
          <h2 className="font-semibold">Connect Meta to see ads</h2>
          <p className="text-zinc-600">
            Meta gives access only to people who confirmed their identity at{" "}
            <a href="https://www.facebook.com/ID" target="_blank" rel="noreferrer" className="underline">facebook.com/ID</a>, which can take a few days. {META_LIBRARY_COVERAGE}
          </p>
        </div>
        {button("Connect Meta", true)}
      </section>
    );
  }
  return (
    <>
      {expired && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-red-50 p-3 text-sm text-red-800">
          <p className="max-w-3xl">
            Meta doesn&rsquo;t let us read ads any more, so nothing is refreshed. {c.last_error && <>Meta said: &ldquo;{c.last_error}&rdquo;. </>}
            Check that your identity is confirmed at <a href="https://www.facebook.com/ID" target="_blank" rel="noreferrer" className="underline">facebook.com/ID</a>, then connect again.
          </p>
          {button("Connect again", true)}
        </div>
      )}
      {soon && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          <p>The Meta login ends on {day(c.expires_at!)}. Connect again to keep ads up to date.</p>
          {button("Connect again", false)}
        </div>
      )}
      {limited && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Meta&rsquo;s request limit is reached. The next try is at {time(c.rate_limited_until!)}; until then you see the ads from the last refresh.</p>}
      {manage && !expired && !soon && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-500">
          <span>Meta is connected{c.expires_at ? ` until ${day(c.expires_at)}` : ""}.</span>
          {owner && (
            <form action={disconnectMeta}>
              <input type="hidden" name="kind" value="meta_ad_library" />
              <SubmitButton className="underline">Disconnect</SubmitButton>
            </form>
          )}
        </div>
      )}
    </>
  );
}
