import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { requireBrand } from "@/lib/auth";
import { authorizeUrl } from "@/lib/instagram";

export async function GET(request: NextRequest) {
  await requireBrand();
  let url: string;
  try {
    const state = randomBytes(24).toString("base64url");
    url = authorizeUrl(state);
    const res = NextResponse.redirect(url);
    res.cookies.set("ig_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 600,
      path: "/api/instagram",
    });
    return res;
  } catch (e) {
    return NextResponse.redirect(new URL(`/accounts?error=${encodeURIComponent((e as Error).message)}`, request.url));
  }
}
