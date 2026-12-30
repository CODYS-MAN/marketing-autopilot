import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isOwner } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";
import { authorizeUrl } from "@/lib/meta-ad-library";

export async function GET(request: NextRequest) {
  const ctx = await requireBrand();
  const kind = request.nextUrl.searchParams.get("for") === "drafts" ? "meta_ads" : "meta_ad_library";
  const plan = z.uuid().safeParse(request.nextUrl.searchParams.get("plan")).data ?? "";
  try {
    if (!(await isOwner(ctx))) throw new Error("Only an owner of the workspace can connect Meta.");
    // What it is for and where to go back to travel in the state, which has to match the cookie.
    const state = [kind, plan, randomBytes(24).toString("base64url")].join(".");
    const res = NextResponse.redirect(authorizeUrl(state, kind));
    res.cookies.set("ads_meta_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 600,
      path: "/api/ads/meta",
    });
    return res;
  } catch (e) {
    return NextResponse.redirect(new URL(`${plan ? `/ads/plans/${plan}` : "/ads"}?error=${encodeURIComponent((e as Error).message)}`, request.url));
  }
}
