import type { BlogSettings } from "@ma/core";
import { requireBrand } from "@/lib/auth";
import { SettingsForm } from "../forms";

export default async function BlogSettingsPage() {
  const { supabase, brand } = await requireBrand();
  const { data: s } = await supabase.from("blog_settings").select("*").eq("brand_id", brand.id).maybeSingle<BlogSettings>();
  const { data: account } = await supabase.from("accounts").select("timezone").limit(1).maybeSingle<{ timezone: string }>();
  return (
    <div className="space-y-4">
      {!brand.app_store_url && (
        <p className="max-w-3xl rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          The brand kit has no App Store link, so articles have no download button. Add it under Brand kit.
        </p>
      )}
      <SettingsForm
        timezones={Intl.supportedValuesOf("timeZone")}
        s={s ?? { site_host: "", author: brand.name, tagline: "", directions: "", active: true, run_days: [2], run_time: "09:00", timezone: account?.timezone ?? "UTC" }}
      />
    </div>
  );
}
