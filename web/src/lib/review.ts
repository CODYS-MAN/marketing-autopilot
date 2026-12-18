import "server-only";
import {
  type Account,
  type Brand,
  type CaptionIssue,
  glossaryForLocale,
  type GlossaryTermRow,
  isMasterLocale,
  nextFreeSlot,
  type PostingSlot,
  SLOT_HOLDING_STATUSES,
  validateCaption,
  type Variant,
} from "@ma/core";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Issues that block approval. Glossary problems are warnings: a human may knowingly override them. */
export const BLOCKING: CaptionIssue["code"][] = [
  "empty_caption",
  "caption_too_long",
  "title_too_long",
  "too_many_hashtags",
  "invalid_hashtag",
  "duplicate_hashtag",
  "banned_claim",
];

export async function checkCaption(
  supabase: SupabaseClient,
  variant: Pick<Variant, "caption" | "hashtags" | "locale" | "brief_id"> & Partial<Pick<Variant, "platform" | "kind">>,
  brand: Brand,
) {
  const { data: glossary } = await supabase.from("glossary_terms").select("*").eq("brand_id", brand.id).returns<GlossaryTermRow[]>();
  const { data: brief } = await supabase.from("briefs").select("master").eq("id", variant.brief_id).maybeSingle();
  const master = (brief?.master as { caption?: string } | null)?.caption;
  const issues = validateCaption(variant, {
    platform: variant.platform,
    tiktokPhoto: variant.platform === "tiktok" && variant.kind !== "reel",
    bannedClaims: brand.banned_claims,
    glossary: glossaryForLocale(glossary ?? [], variant.locale),
    sourceText: isMasterLocale(variant.locale) ? undefined : master,
  });
  return { issues, blocking: issues.filter((i) => BLOCKING.includes(i.code)) };
}

/** Next free slot for an account, ignoring `excludeVariantId`'s own current slot. */
export async function freeSlotFor(
  supabase: SupabaseClient,
  account: Account,
  excludeVariantId: string,
  leadMinutes = 15,
): Promise<Date | null> {
  const { data } = await supabase
    .from("variants")
    .select("id, scheduled_at")
    .eq("account_id", account.id)
    .neq("id", excludeVariantId)
    .not("scheduled_at", "is", null)
    .in("status", SLOT_HOLDING_STATUSES as string[]);
  return nextFreeSlot({
    slots: account.slots as PostingSlot[],
    timeZone: account.timezone,
    taken: (data ?? []).map((r) => new Date(r.scheduled_at as string)),
    after: new Date(),
    leadMinutes,
  });
}
