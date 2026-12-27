import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { isOwner } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";
import { authorizeUrl } from "@/lib/meta-ad-library";

export async function GET(request: NextRequest) {
  const ctx = await requireBrand();
  try {
    if (!(await isOwner(ctx))) throw new Error("Only an owner of the workspace can connect Meta.");
    const state = randomBytes(24).toString("base64url");
    const res = NextResponse.redirect(authorizeUrl(state));
    res.cookies.set("ads_meta_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 600,
      path: "/api/ads/meta",
    });
    return res;
  } catch (e) {
    return NextResponse.redirect(new URL(`/ads?error=${encodeURIComponent((e as Error).message)}`, request.url));
  }
}
