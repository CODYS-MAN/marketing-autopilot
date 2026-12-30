import { type NextRequest, NextResponse } from "next/server";
import { catchUpAds, isOwner } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";
import { exchangeCode } from "@/lib/meta-ad-library";
import { createAdminClient } from "@/lib/supabase/server";

/** Meta logins of the Ads section. The token goes straight into Vault and never reaches the browser. */
export async function GET(request: NextRequest) {
  // Set by /connect: "<kind>.<plan or nothing>.<random>". The cookie is the trusted copy.
  const expected = request.cookies.get("ads_meta_oauth_state")?.value;
  const [kind, plan] = (expected ?? "").split(".") as [string, string | undefined];
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`${plan ? `/ads/plans/${plan}` : "/ads"}?${q}`, request.url));
    res.cookies.delete({ name: "ads_meta_oauth_state", path: "/api/ads/meta" });
    return res;
  };
  const ctx = await requireBrand();
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back(`error=${encodeURIComponent(params.get("error_description") ?? params.get("error")!)}`);
  const state = params.get("state");
  if (!state || !expected || state !== expected || (kind !== "meta_ad_library" && kind !== "meta_ads")) return back("error=OAuth+state+mismatch%3B+try+again");
  const code = params.get("code");
  if (!code) return back("error=Missing+code");

  try {
    if (!(await isOwner(ctx))) throw new Error("Only an owner of the workspace can connect Meta.");
    const { token, expiresAt } = await exchangeCode(code);
    const { data: id, error } = await createAdminClient().rpc("store_ads_token", {
      p_brand_id: ctx.brand.id,
      p_kind: kind,
      p_token: token,
      p_expires_at: expiresAt?.toISOString() ?? null,
      p_user_id: ctx.user.id,
    });
    if (error) throw new Error(error.message);
    await ctx.supabase.from("audit_log").insert({ action: "ads_meta_connected", entity: "ads_connection", entity_id: id, data: { kind } });
    if (kind === "meta_ad_library") await catchUpAds(ctx);
    return back("connected=1");
  } catch (e) {
    return back(`error=${encodeURIComponent((e as Error).message)}`);
  }
}
