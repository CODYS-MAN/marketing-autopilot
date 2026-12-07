import type { Brand } from "@ma/core";
import { requireUser } from "@/lib/auth";
import { PromptBuilder } from "./prompt-builder";

export default async function UgcPage() {
  const { supabase } = await requireUser();
  const { data: brand } = await supabase.from("brands").select("*").order("created_at").limit(1).maybeSingle<Brand>();
  const firstLine = brand?.product_facts?.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 200) ?? "";

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">UGC creators</h1>
        <p className="max-w-3xl text-sm text-zinc-500">
          Fill in your offer, copy the prompt into your own agent (Claude, Codex or similar), then give it a CSV of creators.
          It checks each creator, drafts a personal offer and returns the same list filled in. It never sends anything until
          you approve it.
        </p>
      </div>
      <PromptBuilder
        storageKey={`ugc-brief:${brand?.id ?? "none"}`}
        defaults={{
          brand: brand?.name ?? "",
          product: firstLine,
          productUrl: brand?.app_store_url ?? "",
        }}
      />
    </div>
  );
}
