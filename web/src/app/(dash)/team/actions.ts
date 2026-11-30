"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };

type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function requireOwner(ctx: Ctx) {
  const { data } = await ctx.supabase
    .from("brand_members")
    .select("role")
    .eq("brand_id", ctx.brand.id)
    .eq("user_id", ctx.user.id)
    .maybeSingle();
  if (data?.role !== "owner") throw new Error("Only the workspace owner can manage the team");
}

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ctx = await requireBrand();
    await requireOwner(ctx);
    const ok = await fn(ctx);
    refresh();
    return { ok };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

export async function inviteMember(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const email = z.email("Enter a valid email").parse(String(form.get("email") ?? "").trim().toLowerCase());
    const { data: member } = await ctx.supabase.from("brand_members").select("user_id").eq("brand_id", ctx.brand.id).eq("email", email).maybeSingle();
    if (member) throw new Error(`${email} is already in the workspace`);
    const { error } = await ctx.supabase.from("brand_invites").insert({ brand_id: ctx.brand.id, email, invited_by: ctx.user.id });
    if (error) throw new Error(error.code === "23505" ? `${email} is already invited` : error.message);
    await ctx.supabase.from("audit_log").insert({ action: "member_invited", entity: "brand", entity_id: ctx.brand.id, data: { email } });
    return `Invited ${email}`;
  });
}

export async function revokeInvite(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = z.string().uuid().parse(form.get("id"));
    const { error } = await ctx.supabase.from("brand_invites").delete().eq("id", id).eq("brand_id", ctx.brand.id);
    if (error) throw new Error(error.message);
    await ctx.supabase.from("audit_log").insert({ action: "invite_revoked", entity: "brand", entity_id: ctx.brand.id, data: { invite: id } });
    return "Invite revoked";
  });
}

export async function removeMember(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const userId = z.string().uuid().parse(form.get("user_id"));
    if (userId === ctx.user.id) throw new Error("You can't remove yourself");
    const { data, error } = await ctx.supabase
      .from("brand_members")
      .delete()
      .eq("brand_id", ctx.brand.id)
      .eq("user_id", userId)
      .select("email");
    if (error) throw new Error(error.message);
    const email = (data?.[0] as { email?: string } | undefined)?.email ?? "member";
    // Their old invite is spent; delete it so the address can be invited again later.
    await ctx.supabase.from("brand_invites").delete().eq("brand_id", ctx.brand.id).eq("email", email);
    await ctx.supabase.from("audit_log").insert({ action: "member_removed", entity: "brand", entity_id: ctx.brand.id, data: { user_id: userId, email } });
    return `Removed ${email}`;
  });
}
