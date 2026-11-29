import type { EmailOtpType } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Sign-in landing. Accepts either:
 * - `code`: the PKCE code from a magic link requested in this browser, or
 * - `token_hash` + `type`: a one-time email token (works in any browser; also what
 *   `auth.admin.generateLink` returns when the email rate limit blocks a new link).
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const next = params.get("next") ?? "/review";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/review";
  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const type = params.get("type") as EmailOtpType | null;

  const supabase = await createClient();
  let ok = false;
  if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  } else if (tokenHash && type) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  }
  return NextResponse.redirect(new URL(ok ? safeNext : "/login?error=auth", request.url));
}
