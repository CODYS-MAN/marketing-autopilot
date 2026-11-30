import { type NextRequest, NextResponse } from "next/server";
import { requireBrand } from "@/lib/auth";
import { exchangeCode } from "@/lib/instagram";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Meta login callback (Instagram API with Unified login). Runs server-side only: the token goes
 * straight into Supabase Vault via a service-role RPC and is never sent to the browser.
 * Every Instagram account shared in the login dialog is connected (or reconnected).
 */
export async function GET(request: NextRequest) {
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/accounts?${q}`, request.url));
    res.cookies.delete({ name: "ig_oauth_state", path: "/api/instagram" });
    return res;
  };
  const { user, brand } = await requireBrand();
  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back(`error=${encodeURIComponent(params.get("error_description") ?? params.get("error")!)}`);

  const state = params.get("state");
  const expected = request.cookies.get("ig_oauth_state")?.value;
  if (!state || !expected || state !== expected) return back("error=OAuth+state+mismatch%3B+try+again");
  const code = params.get("code");
  if (!code) return back("error=Missing+code");

  try {
    const ig = await exchangeCode(code);
    const admin = createAdminClient();
    const handles: string[] = [];
    for (const shared of ig.accounts) {
      const { data: existing } = await admin
        .from("accounts")
        .select("id")
        .eq("brand_id", brand.id)
        .eq("platform", "instagram")
        .eq("remote_user_id", shared.igUserId)
        .maybeSingle();
      let accountId = existing?.id as string | undefined;
      if (accountId) {
        await admin.from("accounts").update({ handle: shared.username }).eq("id", accountId);
      } else {
        const { data: created, error } = await admin
          .from("accounts")
          .insert({
            owner_id: user.id,
            brand_id: brand.id,
            platform: "instagram",
            handle: shared.username,
            remote_user_id: shared.igUserId,
            account_type: "professional",
          })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        accountId = created.id as string;
      }
      const { error: tokErr } = await admin.rpc("store_account_token", {
        p_account_id: accountId,
        p_token: ig.token,
        p_expires_at: ig.expiresAt?.toISOString() ?? null,
      });
      if (tokErr) throw new Error(tokErr.message);
      await admin.from("audit_log").insert({
        owner_id: user.id,
        actor: "user",
        action: existing ? "account_reconnected" : "account_connected",
        entity: "account",
        entity_id: accountId,
        data: { handle: shared.username },
      });
      handles.push(shared.username);
    }
    return back(`connected=${encodeURIComponent(handles.join(", @"))}`);
  } catch (e) {
    return back(`error=${encodeURIComponent((e as Error).message)}`);
  }
}
