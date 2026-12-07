import { UGC_FIND_FIELDS, type UgcBrief } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { FindForm } from "../ugc-forms";

export default async function UgcFindPage() {
  const { supabase, brand } = await requireBrand();
  const { data } = await supabase.from("ugc_settings").select("brief").eq("brand_id", brand.id).maybeSingle<{ brief: UgcBrief }>();
  const firstLine = brand.product_facts?.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 200) ?? "";
  const initial: UgcBrief = {
    brand: brand.name,
    product: firstLine,
    productUrl: brand.app_store_url ?? "",
    platforms: "TikTok, Instagram",
    count: "50",
    ...(data?.brief ?? {}),
  };
  return <FindForm fields={UGC_FIND_FIELDS} initial={initial} />;
}
