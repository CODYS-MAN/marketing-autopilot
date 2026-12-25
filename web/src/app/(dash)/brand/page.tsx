import { BRAND_KIT_BUCKET, type Brand, type BrandAsset, type GlossaryTermRow, type MusicTrack, normalizeVisual } from "@ma/core";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { requireUser } from "@/lib/auth";
import { deleteGlossaryTerm } from "./actions";
import { BrandForm, GlossaryForm } from "./forms";
import { MusicKit } from "./music";
import { type KitAsset, VisualKit } from "./visual-kit";

const TABS = [
  { key: "voice", label: "Voice & facts" },
  { key: "visual", label: "Visual" },
  { key: "music", label: "Music" },
  { key: "glossary", label: "Glossary" },
] as const;

export default async function BrandPage({ searchParams }: PageProps<"/brand">) {
  const sp = await searchParams;
  const { supabase } = await requireUser();
  const { data: brand } = await supabase.from("brands").select("*").order("created_at").limit(1).maybeSingle<Brand>();
  const tab = brand ? (TABS.find((t) => t.key === sp.tab)?.key ?? "voice") : "voice";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Brand kit</h1>
        <p className="max-w-2xl text-sm text-zinc-500">
          Everything Claude reads and uses before it writes a caption or builds a slide. Visual assets are used as-is: Claude never redraws the logo or the app UI.
        </p>
      </div>
      <nav className="flex gap-1 border-b border-zinc-200" role="tablist">
        {TABS.map((t) => (
          <Link
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            href={t.key === "voice" ? "/brand" : `/brand?tab=${t.key}`}
            className={`-mb-px border-b-2 px-4 py-3 text-sm ${tab === t.key ? "border-zinc-900 font-semibold text-zinc-900" : "border-transparent font-medium text-zinc-500 hover:text-zinc-800"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "voice" && <VoiceTab brand={brand} />}
      {tab === "visual" && brand && <VisualTab supabase={supabase} brand={brand} />}
      {tab === "music" && brand && <MusicTab supabase={supabase} brand={brand} />}
      {tab === "glossary" && brand && <GlossaryTab supabase={supabase} brand={brand} />}
    </div>
  );
}

type Supabase = Awaited<ReturnType<typeof requireUser>>["supabase"];

async function VisualTab({ supabase, brand }: { supabase: Supabase; brand: Brand }) {
  const { data } = await supabase.from("brand_assets").select("*").eq("brand_id", brand.id).order("sort").order("created_at").returns<BrandAsset[]>();
  const rows = (data ?? []).filter((a) => a.key);
  const paths = rows.map((a) => a.storage_path).filter((p): p is string => !!p);
  const { data: signed } = paths.length ? await supabase.storage.from(BRAND_KIT_BUCKET).createSignedUrls(paths, 3600) : { data: [] };
  const urls = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
  const assets: KitAsset[] = rows.map((a) => ({ ...a, url: a.storage_path ? (urls.get(a.storage_path) ?? null) : null }));
  return <VisualKit brandId={brand.id} initialVisual={normalizeVisual(brand.visual)} assets={assets} />;
}

async function MusicTab({ supabase, brand }: { supabase: Supabase; brand: Brand }) {
  const { data } = await supabase.from("music_tracks").select("*").eq("brand_id", brand.id).order("created_at").returns<MusicTrack[]>();
  const tracks = data ?? [];
  const { data: signed } = tracks.length ? await supabase.storage.from(BRAND_KIT_BUCKET).createSignedUrls(tracks.map((t) => t.storage_path), 3600) : { data: [] };
  const urls = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
  return <MusicKit brandId={brand.id} tracks={tracks.map((t) => ({ ...t, url: urls.get(t.storage_path) ?? null }))} />;
}

function VoiceTab({ brand }: { brand: Brand | null }) {
  return (
    <div className="max-w-3xl">
      <section className="card">
        <h2 className="mb-1 font-semibold">Voice &amp; facts</h2>
        <p className="mb-4 text-sm text-zinc-500">
          Everything Claude reads before writing a caption. Captions are checked against banned claims and the glossary before
          you see them.
        </p>
        {!brand && <p className="mb-4 rounded bg-amber-50 p-2 text-sm text-amber-900">Set up your brand to get started.</p>}
        <BrandForm brand={brand} />
      </section>
    </div>
  );
}

async function GlossaryTab({ supabase, brand }: { supabase: Supabase; brand: Brand }) {
  const { data: terms } = await supabase.from("glossary_terms").select("*").eq("brand_id", brand.id).order("term").returns<GlossaryTermRow[]>();
  return (
    <div className="max-w-3xl">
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
