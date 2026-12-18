"use server";
import { isValidTimeZone, PostingSlotsSchema } from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { serverEnv } from "@/lib/env";
import { revoke as revokeTikTok } from "@/lib/tiktok";
import { requireUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";

export type FormState = { ok?: boolean; error?: string };

const AccountForm = z.object({
  id: z.string().uuid(),
  locale: z.string().trim().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Locale must look like es-ES"),
  timezone: z.string().trim().refine(isValidTimeZone, "Unknown timezone"),
  times: z.string(),
});

/** "09:00, 18:30" + checked weekdays → [{ time, days }] */
export async function saveAccount(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const parsed = AccountForm.safeParse({
    id: form.get("id"),
    locale: form.get("locale"),
    timezone: form.get("timezone"),
    times: form.get("times") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; ") };
  const days = form.getAll("days").map(Number).filter((d) => d >= 0 && d <= 6);
  const times = parsed.data.times.split(/[\s,]+/).filter(Boolean).map((t) => (t.length === 4 ? `0${t}` : t));
  const slots = PostingSlotsSchema.safeParse(
    [...new Set(times)].sort().map((time) => (days.length === 0 || days.length === 7 ? { time } : { time, days })),
  );
  if (!slots.success) return { error: "Posting times must be HH:MM, separated by commas" };
  if (slots.data.length === 0) return { error: "Add at least one posting time" };
  const { error } = await supabase
    .from("accounts")
    .update({ locale: parsed.data.locale, timezone: parsed.data.timezone, slots: slots.data })
    .eq("id", parsed.data.id);
  if (error) return { error: error.message };
  refresh();
  return { ok: true };
}

/**
 * Disconnect: forget the account's token and stop posting, but keep the account and its posts.
 * Scheduled posts go back to review. Connecting the same Instagram account again picks it up.
 */
export async function disconnectAccount(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const id = z.string().uuid().parse(form.get("id"));
  // RLS: only members of the account's workspace see it.
  const { data: account } = await supabase.from("accounts").select("id, handle, platform").eq("id", id).maybeSingle();
  if (!account) return { error: "Account not found" };
  const admin = createAdminClient();
  // TikTok: also withdraw the app's access on TikTok's side (best effort).
  if (account.platform === "tiktok" && serverEnv.tiktokConfigured()) {
    const { data: token } = await admin.rpc("get_account_token", { p_account_id: id });
    if (token) await revokeTikTok(token as string);
  }
  const { error } = await admin.rpc("disconnect_account", { p_account_id: id });
  if (error) return { error: error.message };
  await supabase
    .from("audit_log")
    .insert({ action: "account_disconnected", entity: "account", entity_id: id, data: { handle: account.handle } });
  refresh();
  return { ok: true };
}
