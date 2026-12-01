import type { Brand, GlossaryTermRow } from "@ma/core";
import { SubmitButton } from "@/components/submit-button";
import { requireUser } from "@/lib/auth";
import { deleteGlossaryTerm } from "./actions";
import { BrandForm, GlossaryForm } from "./forms";

export default async function BrandPage() {
  const { supabase } = await requireUser();
  const { data: brand } = await supabase.from("brands").select("*").order("created_at").limit(1).maybeSingle<Brand>();
  const { data: terms } = brand
    ? await supabase.from("glossary_terms").select("*").eq("brand_id", brand.id).order("term").returns<GlossaryTermRow[]>()
    : { data: [] as GlossaryTermRow[] };

  return (
    <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
      <section className="card">
        <h1 className="mb-1 text-lg font-semibold">Brand kit</h1>
        <p className="mb-4 text-sm text-zinc-500">
          Everything Claude reads before writing a caption. Captions are checked against banned claims and the glossary before
          you see them.
        </p>
        {!brand && <p className="mb-4 rounded bg-amber-50 p-2 text-sm text-amber-900">Set up your brand to get started.</p>}
        <BrandForm brand={brand} />
      </section>

      <section className="card h-fit">
        <h2 className="mb-1 font-semibold">Glossary</h2>
        <p className="mb-3 text-sm text-zinc-500">
          Terms that must never be translated (leave translation empty), or that have a fixed translation. Locale can be a
          language (<code>es</code>), an exact locale (<code>es-MX</code>) or empty for all.
        </p>
        {brand ? (
          <>
            <table className="mb-4 w-full text-sm">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-1">Term</th>
                  <th>Translation</th>
                  <th>Locale</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(terms ?? []).map((t) => (
                  <tr key={t.id} className="border-t border-zinc-100 align-top">
                    <td className="py-1.5 font-medium">
                      {t.term}
                      {t.note && <div className="text-xs font-normal text-zinc-500">{t.note}</div>}
                    </td>
                    <td>{t.translation ?? <span className="text-zinc-400">never translate</span>}</td>
                    <td>{t.locale ?? <span className="text-zinc-400">all</span>}</td>
                    <td className="text-right">
                      <form action={deleteGlossaryTerm}>
                        <input type="hidden" name="id" value={t.id} />
                        <SubmitButton className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline">Remove</SubmitButton>
                      </form>
                    </td>
                  </tr>
                ))}
                {(terms ?? []).length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-2 text-zinc-400">
                      No terms yet. Add your product name first.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <GlossaryForm brandId={brand.id} />
          </>
        ) : (
          <p className="text-sm text-zinc-400">Save the brand first.</p>
        )}
      </section>
    </div>
  );
}
