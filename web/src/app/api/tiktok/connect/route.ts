import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { requireBrand } from "@/lib/auth";
import { authorizeUrl } from "@/lib/tiktok";

export async function GET(request: NextRequest) {
  await requireBrand();
  try {
    const state = randomBytes(24).toString("base64url");
    const res = NextResponse.redirect(authorizeUrl(state));
    res.cookies.set("tt_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 600,
      path: "/api/tiktok",
    });
    return res;
  } catch (e) {
    return NextResponse.redirect(new URL(`/accounts?error=${encodeURIComponent((e as Error).message)}`, request.url));
  }
}
