import "server-only";
import type { Brand } from "@ma/core";
import { redirect } from "next/navigation";
import { serverEnv } from "./env";
import { createClient } from "./supabase/server";

/**
 * Signed-in user + RLS-scoped client. Redirects to /login otherwise.
 * Who may use the dashboard: emails in ALLOWED_EMAILS (workspace owners) and anyone invited to a
 * workspace. An invite turns into a membership here, the first time that person signs in.
 */
export async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect("/login");
  const allowed = serverEnv.allowedEmails();
  if (allowed.length > 0 && !allowed.includes((user.email ?? "").toLowerCase())) {
    const { data: memberships } = await supabase.rpc("accept_brand_invites");
    if (!memberships) {
      await supabase.auth.signOut();
      redirect("/login?error=not_allowed");
    }
  }
  return { supabase, user };
}

/** The user's brand (P1 is single-brand per user). Redirects to brand setup if missing. */
export async function requireBrand() {
  const ctx = await requireUser();
  const { data: brand } = await ctx.supabase
    .from("brands")
    .select("*")
    .order("created_at")
    .limit(1)
    .maybeSingle<Brand>();
  if (!brand) redirect("/brand?setup=1");
  return { ...ctx, brand };
}
