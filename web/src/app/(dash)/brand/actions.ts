"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

const BrandForm = z.object({
  id: z.string().uuid().optional().or(z.literal("")),
  name: z.string().trim().min(1, "Name is required").max(100),
  product_facts: z.string().max(20000),
  voice: z.string().max(5000),
  banned_claims: z.string().max(5000),
  cta: z.string().max(500),
  app_store_url: z.union([z.literal(""), z.url()]),
  default_hashtags: z.string().max(2000),
});

export type FormState = { ok?: boolean; error?: string };

export async function saveBrand(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = BrandForm.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; ") };
  const v = parsed.data;
  const row = {
    name: v.name,
    product_facts: v.product_facts,
    voice: v.voice,
    banned_claims: lines(v.banned_claims),
    cta: v.cta,
    app_store_url: v.app_store_url || null,
    default_hashtags: v.default_hashtags
      .split(/[\s,]+/)
      .map((t) => t.replace(/^#+/, ""))
      .filter(Boolean),
  };
  const { error } = v.id
    ? await supabase.from("brands").update(row).eq("id", v.id)
    : await supabase.from("brands").insert({ ...row, owner_id: user.id });
  if (error) return { error: error.message };
  await supabase.from("audit_log").insert({ action: v.id ? "brand_updated" : "brand_created", entity: "brand", entity_id: v.id || null });
  if (!v.id) redirect("/brand");
  refresh();
  return { ok: true };
}

const TermForm = z.object({
  brand_id: z.string().uuid(),
  term: z.string().trim().min(1).max(200),
  translation: z.string().trim().max(200),
  locale: z.string().trim().max(20),
  note: z.string().trim().max(500),
});

export async function addGlossaryTerm(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const parsed = TermForm.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; ") };
  const v = parsed.data;
  const { error } = await supabase.from("glossary_terms").insert({
    brand_id: v.brand_id,
    term: v.term,
    translation: v.translation || null,
    locale: v.locale || null,
    note: v.note || null,
  });
  if (error) return { error: error.code === "23505" ? "That term already exists for this locale." : error.message };
  refresh();
  return { ok: true };
}

export async function deleteGlossaryTerm(form: FormData) {
  const { supabase } = await requireUser();
  const id = z.string().uuid().parse(form.get("id"));
  await supabase.from("glossary_terms").delete().eq("id", id);
  refresh();
}
