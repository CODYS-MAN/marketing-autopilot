"use client";
import type { Brand } from "@ma/core";
import { useActionState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { addGlossaryTerm, type FormState, saveBrand } from "./actions";

export function BrandForm({ brand }: { brand: Brand | null }) {
  const [state, action] = useActionState<FormState, FormData>(saveBrand, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={brand?.id ?? ""} />
      <div>
        <label className="label">Name</label>
        <input className="input" name="name" defaultValue={brand?.name ?? ""} placeholder="Flashblock" required />
      </div>
      <div>
        <label className="label">Product facts</label>
        <textarea className="input min-h-40" name="product_facts" defaultValue={brand?.product_facts ?? ""}
          placeholder="What the app does, who it's for, key features, pricing/trial facts that match the App Store listing." />
      </div>
      <div>
        <label className="label">Voice</label>
        <textarea className="input min-h-24" name="voice" defaultValue={brand?.voice ?? ""}
          placeholder="Tone, words we use / avoid, emoji policy, examples of captions that worked." />
      </div>
      <div>
        <label className="label">Banned claims</label>
        <textarea className="input min-h-24 font-mono text-xs" name="banned_claims" defaultValue={(brand?.banned_claims ?? ["guaranteed", "cure", "100% effective"]).join("\n")} />
        <p className="help">One per line. Matched case-insensitively in every language you list here; add translations if needed.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Call to action</label>
          <input className="input" name="cta" defaultValue={brand?.cta ?? ""} placeholder="Download Flashblock — link in bio" />
        </div>
        <div>
          <label className="label">App Store link</label>
          <input className="input" name="app_store_url" type="url" defaultValue={brand?.app_store_url ?? ""} placeholder="https://apps.apple.com/app/id…" />
        </div>
      </div>
      <div>
        <label className="label">Default hashtags</label>
        <input className="input" name="default_hashtags" defaultValue={(brand?.default_hashtags ?? []).join(" ")} placeholder="studytok flashcards" />
        <p className="help">Suggestions for Claude; it tunes hashtags per locale.</p>
      </div>
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Saving…">
          {brand ? "Save brand kit" : "Create brand"}
        </SubmitButton>
        {state.ok && <span className="text-sm text-emerald-700">Saved.</span>}
        {state.error && <span className="text-sm text-red-600">{state.error}</span>}
      </div>
    </form>
  );
}

export function GlossaryForm({ brandId }: { brandId: string }) {
  const [state, action] = useActionState<FormState, FormData>(addGlossaryTerm, {});
  return (
    <form action={action} className="grid grid-cols-2 gap-2">
      <input type="hidden" name="brand_id" value={brandId} />
      <input className="input" name="term" placeholder="Term (e.g. Flashblock)" required />
      <input className="input" name="translation" placeholder="Translation (optional)" />
      <input className="input" name="locale" placeholder="Locale (optional)" />
      <input className="input" name="note" placeholder="Note (optional)" />
      <div className="col-span-2 flex items-center gap-3">
        <SubmitButton pendingText="Adding…">Add term</SubmitButton>
        {state.error && <span className="text-sm text-red-600">{state.error}</span>}
      </div>
    </form>
  );
}
