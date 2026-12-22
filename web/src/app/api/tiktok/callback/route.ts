import { type NextRequest, NextResponse } from "next/server";
import { requireBrand } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { exchangeCode, storeTokens, TIKTOK_SCOPES, userInfo } from "@/lib/tiktok";

/**
 * TikTok Login Kit callback. Server-side only: both tokens go straight into Supabase Vault and never
 * reach the browser. Connecting the same TikTok account again reuses its row (and its history).
 */
export async function GET(request: NextRequest) {
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/accounts?${q}`, request.url));
    res.cookies.delete({ name: "tt_oauth_state", path: "/api/tiktok" });
    return res;
  };
  const { user, brand } = await requireBrand();
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back(`error=${encodeURIComponent(params.get("error_description") ?? params.get("error")!)}`);

  const state = params.get("state");
  const expected = request.cookies.get("tt_oauth_state")?.value;
  if (!state || !expected || state !== expected) return back("error=OAuth+state+mismatch%3B+try+again");
  const code = params.get("code");
  if (!code) return back("error=Missing+code");

  try {
    const tokens = await exchangeCode(code);
    const granted = tokens.scope.split(",").map((s) => s.trim());
    const missing = TIKTOK_SCOPES.filter((s) => !granted.includes(s));
    if (missing.includes("video.publish")) throw new Error("TikTok didn't grant posting permission (video.publish). Connect again and allow all permissions.");
    const profile = await userInfo(tokens.access_token);
    const admin = createAdminClient();
    const { data: existing } = await admin
      .from("accounts")
      .select("id")
      .eq("brand_id", brand.id)
      .eq("platform", "tiktok")
      .eq("remote_user_id", profile.open_id)
      .maybeSingle();
    let accountId = existing?.id as string | undefined;
    if (accountId) {
      await admin.from("accounts").update({ handle: profile.username, display_name: profile.display_name }).eq("id", accountId);
    } else {
      const { data: created, error } = await admin
        .from("accounts")
        .insert({
          owner_id: user.id,
          brand_id: brand.id,
          platform: "tiktok",
          handle: profile.username,
          display_name: profile.display_name,
          remote_user_id: profile.open_id,
          account_type: "creator",
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      accountId = created.id as string;
    }
    await storeTokens(accountId, tokens);
    await admin.from("audit_log").insert({
      owner_id: user.id,
      actor: "user",
      action: existing ? "account_reconnected" : "account_connected",
      entity: "account",
      entity_id: accountId,
      data: { handle: profile.username, platform: "tiktok", missing_scopes: missing },
    });
    const warn = missing.length ? `&warning=${encodeURIComponent(`TikTok didn't grant: ${missing.join(", ")}. ${missing.includes("video.upload") ? "Sending drafts won't work. " : ""}${missing.some((s) => s !== "video.upload") ? "Stats may be missing." : ""}`.trim())}` : "";
    return back(`connected=${encodeURIComponent(profile.username)}${warn}`);
  } catch (e) {
    return back(`error=${encodeURIComponent((e as Error).message)}`);
  }
}
