"use client";
import {
  type AssetKind,
  BRAND_KIT_BUCKET,
  BRAND_KIT_MAX_BYTES,
  type BrandAsset,
  type BrandColor,
  type BrandVisual,
  brandKitPayload,
  COLOR_ROLES,
  CONTRAST_LABELS,
  colorPairs,
  FONT_EXTENSIONS,
  SCREENSHOT_CATEGORIES,
  type TextStyle,
  visualReadiness,
} from "@ma/core";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/browser";
import { deleteAsset, type KitResult, saveAsset, saveVisual } from "./visual-actions";

export type KitAsset = BrandAsset & { url: string | null };

// ---------------------------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------------------------

const uid = () => Math.random().toString(36).slice(2, 10);
const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
const FONT_MIME: Record<string, string> = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };

function Section({ id, title, sub, action, children }: { id: string; title: string; sub: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={`sec-${id}`} className="card scroll-mt-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-sm text-zinc-500">{sub}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty({ title, sub, onClick }: { title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-50 px-4 py-7 text-center text-sm text-zinc-500 hover:border-zinc-400 hover:text-zinc-800">
      <span className="flex size-8 items-center justify-center rounded-full bg-zinc-100 text-lg text-zinc-800">+</span>
      <b className="font-semibold text-zinc-800">{title}</b>
      <span className="text-xs">{sub}</span>
    </button>
  );
}

function AddTile({ label, onClick, className = "" }: { label: string; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} className={`flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-50 p-4 text-sm text-zinc-500 hover:border-zinc-400 hover:text-zinc-800 ${className}`}>
      <span className="flex size-8 items-center justify-center rounded-full bg-zinc-100 text-lg text-zinc-800">+</span>
      {label}
    </button>
  );
}

function Tag({ children, tone = "zinc", onRemove }: { children: React.ReactNode; tone?: "zinc" | "ok" | "warn" | "bad"; onRemove?: () => void }) {
  const tones = { zinc: "bg-zinc-100 text-zinc-700", ok: "bg-emerald-50 text-emerald-800", warn: "bg-orange-50 text-orange-800", bad: "bg-red-50 text-red-800" };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label="Remove" className="pl-0.5 leading-none">
          ✕
        </button>
      )}
    </span>
  );
}

function Thumb({ url, alt, className = "", bg }: { url: string | null; alt: string; className?: string; bg?: string }) {
  return (
    <div className={`flex items-center justify-center overflow-hidden rounded-md bg-[#F4F2EF] ${className}`} style={bg ? { background: bg } : undefined}>
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed Storage URLs
        <img src={url} alt={alt} className="max-h-full max-w-full object-contain" />
      ) : (
        <span className="p-2 text-center text-xs text-zinc-400">{alt || "No image"}</span>
      )}
    </div>
  );
}

function InlineAdd({ placeholder, onAdd }: { placeholder: string; onAdd: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form
      className="flex gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) onAdd(v.trim());
        setV("");
      }}
    >
      <input className="input !w-56 !rounded-full !py-1 text-xs" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      <button className="btn !py-1 text-xs">Add</button>
    </form>
  );
}

function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick} className={`relative h-6 w-10 shrink-0 rounded-full transition ${on ? "bg-zinc-900" : "bg-zinc-300"}`}>
      <span className={`absolute top-[3px] size-[18px] rounded-full bg-white transition-all ${on ? "left-[19px]" : "left-[3px]"}`} />
    </button>
  );
}

async function uploadFile(brandId: string, file: File): Promise<{ path: string; mime: string }> {
  if (file.size > BRAND_KIT_MAX_BYTES) throw new Error(`${file.name} is over ${BRAND_KIT_MAX_BYTES / 1024 / 1024} MB.`);
  const ext = (file.name.split(".").pop() ?? "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
  const mime = file.type || FONT_MIME[ext] || "application/octet-stream";
  const path = `${brandId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await createClient().storage.from(BRAND_KIT_BUCKET).upload(path, file, { contentType: mime, upsert: false });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return { path, mime };
}

function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

// ---------------------------------------------------------------------------------------------
// Asset editor dialog (schema-driven, like the prototype)
// ---------------------------------------------------------------------------------------------

type FieldType = "text" | "textarea" | "select" | "combo" | "color" | "toggle";
interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  hint?: string;
  options?: readonly string[];
  def?: string;
  half?: boolean;
}

const SCHEMAS: Partial<Record<AssetKind, { kicker: string; title: string; file: "required" | "optional"; fields: FieldDef[]; labelKey: string }>> = {
  logo: {
    kicker: "Logo",
    title: "logo variant",
    file: "required",
    labelKey: "label",
    fields: [
      { key: "label", label: "Name", type: "text", required: true, placeholder: "e.g. Full · light" },
      { key: "useOn", label: "Use on", type: "text", required: true, placeholder: "e.g. Light slides, default", hint: "Claude reads this to choose the variant." },
      { key: "bg", label: "Preview background", type: "color", def: "#FFFFFF" },
    ],
  },
  screenshot: {
    kicker: "App screenshots",
    title: "screenshot",
    file: "required",
    labelKey: "label",
    fields: [
      { key: "label", label: "Name", type: "text", required: true, placeholder: "e.g. Lock screen — TikTok locked" },
      { key: "description", label: "Description · Claude reads this", type: "textarea", required: true, placeholder: "What is on the screen and which moment of the product it shows.", hint: "Be specific: this is how Claude decides which screenshot fits a slide." },
      { key: "useWhen", label: "Use when", type: "text", half: true },
      { key: "avoidWhen", label: "Don’t use when", type: "text", half: true },
      { key: "category", label: "Category", type: "combo", options: SCREENSHOT_CATEGORIES, half: true },
      { key: "locale", label: "Locale", type: "text", def: "en", half: true },
      { key: "version", label: "App version", type: "text", half: true },
      { key: "theme", label: "Theme", type: "select", options: ["Light", "Dark"], half: true },
      { key: "tags", label: "Tags", type: "text", placeholder: "Comma-separated" },
      { key: "outdated", label: "Mark as outdated — Claude stops using it until replaced", type: "toggle" },
    ],
  },
  mockup: {
    kicker: "Device mockups",
    title: "mockup",
    file: "required",
    labelKey: "label",
    fields: [
      { key: "label", label: "Name", type: "text", required: true, placeholder: "e.g. iPhone · front" },
      { key: "use", label: "Use when", type: "text", required: true, placeholder: "e.g. Single-screen slides" },
    ],
  },
  reference: {
    kicker: "Reference designs",
    title: "reference",
    file: "required",
    labelKey: "label",
    fields: [
      { key: "type", label: "Type", type: "select", options: ["match", "avoid"] },
      { key: "label", label: "Name", type: "text", placeholder: "e.g. Competitor tip carousel" },
      { key: "note", label: "Why", type: "text", required: true, placeholder: "e.g. One big number, one idea per slide" },
    ],
  },
  template: {
    kicker: "Slide templates",
    title: "template",
    file: "optional",
    labelKey: "label",
    fields: [
      { key: "label", label: "Name", type: "text", required: true, placeholder: "e.g. Cover" },
      { key: "slots", label: "Slots", type: "text", required: true, placeholder: "e.g. number, headline, subline", hint: "What Claude fills in, comma-separated." },
    ],
  },
};

const OPTION_LABELS: Record<string, string> = { match: "Match this", avoid: "Don’t do this" };

function AssetDialog({ brandId, kind, asset, onClose }: { brandId: string; kind: AssetKind; asset: KitAsset | null; onClose: (msg?: string) => void }) {
  const sc = SCHEMAS[kind]!;
  const ref = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const v: Record<string, unknown> = {};
    for (const f of sc.fields) {
      const raw = f.key === "label" ? asset?.label : asset?.meta[f.key];
      v[f.key] = raw ?? (f.type === "toggle" ? false : (f.def ?? (f.type === "select" ? f.options?.[0] : "")));
      if (Array.isArray(v[f.key])) v[f.key] = (v[f.key] as string[]).join(", ");
    }
    return v;
  });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(asset?.url ?? null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  async function choose() {
    const [f] = await pickFile(IMAGE_ACCEPT);
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setError("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sc.file === "required" && !file && !asset?.storage_path) return setError("Please upload a file.");
    const missing = sc.fields.find((f) => f.required && !String(values[f.key] ?? "").trim());
    if (missing) return setError(`${missing.label} is required.`);
    setBusy(true);
    try {
      const uploaded = file ? await uploadFile(brandId, file) : null;
      const meta: Record<string, unknown> = {};
      for (const f of sc.fields) {
        if (f.key === "label") continue;
        meta[f.key] = f.key === "tags" ? String(values.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean) : values[f.key];
      }
      const r = await saveAsset({ id: asset?.id, kind, label: String(values.label ?? ""), meta, storage_path: uploaded?.path, mime: uploaded?.mime });
      if (r.error) throw new Error(r.error);
      onClose(asset ? "Saved" : "Added");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!asset || !confirm(`Delete “${asset.label}”?`)) return;
    setBusy(true);
    const r = await deleteAsset(asset.id);
    setBusy(false);
    if (r.error) return setError(r.error);
    onClose("Deleted");
  }

  const field = (f: FieldDef) => {
    const v = values[f.key];
    const set = (x: unknown) => setValues((s) => ({ ...s, [f.key]: x }));
    const id = `f-${f.key}`;
    if (f.type === "toggle") {
      return (
        <div key={f.key} className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 px-4 py-3">
          <span className="text-sm font-medium">{f.label}</span>
          <Switch on={!!v} onClick={() => set(!v)} label={f.label} />
        </div>
      );
    }
    const input =
      f.type === "textarea" ? (
        <textarea id={id} className="input min-h-24" value={String(v ?? "")} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />
      ) : f.type === "select" ? (
        <select id={id} className="input" value={String(v ?? "")} onChange={(e) => set(e.target.value)}>
          {f.options!.map((o) => (
            <option key={o} value={o}>
              {OPTION_LABELS[o] ?? o}
            </option>
          ))}
        </select>
      ) : f.type === "color" ? (
        <div className="flex gap-2">
          <input type="color" aria-label={`${f.label} picker`} className="h-10 w-12 shrink-0 rounded-md border border-zinc-300 p-0.5" value={String(v || "#FFFFFF")} onChange={(e) => set(e.target.value.toUpperCase())} />
          <input id={id} className="input font-mono" value={String(v ?? "")} maxLength={7} onChange={(e) => set(e.target.value.toUpperCase())} />
        </div>
      ) : (
        <>
          <input id={id} className="input" value={String(v ?? "")} placeholder={f.placeholder} list={f.type === "combo" ? `${id}-list` : undefined} onChange={(e) => set(e.target.value)} />
          {f.type === "combo" && (
            <datalist id={`${id}-list`}>
              {f.options!.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          )}
        </>
      );
    return (
      <div key={f.key} className={f.half ? "" : "sm:col-span-2"}>
        <label className="label" htmlFor={id}>
          {f.label}
        </label>
        {input}
        {f.hint && <p className="help">{f.hint}</p>}
      </div>
    );
  };

  return (
    <dialog ref={ref} onClose={() => onClose()} className="m-auto w-[min(640px,94vw)] rounded-xl p-0 shadow-2xl backdrop:bg-zinc-900/40">
      <form onSubmit={submit}>
        <div className="flex items-center justify-between border-b border-zinc-100 px-6 py-4">
          <div>
            <div className="text-xs text-zinc-500">{sc.kicker}</div>
            <div className="text-lg font-semibold">{(asset ? "Edit " : "Add ") + sc.title}</div>
          </div>
          <button type="button" className="btn" onClick={() => ref.current?.close()} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="grid max-h-[70vh] gap-4 overflow-auto px-6 py-5 sm:grid-cols-2">
          <button type="button" onClick={choose} className="flex items-center gap-4 rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-50 p-4 text-left sm:col-span-2">
            <Thumb url={preview} alt="" className="size-24 shrink-0" bg={kind === "logo" ? String(values.bg || "#FFFFFF") : undefined} />
            <span>
              <b className="block text-sm">{file?.name ?? (asset?.storage_path ? "Current file" : sc.file === "optional" ? "Upload preview image (optional)" : "Upload file")}</b>
              <span className="text-xs text-zinc-500">PNG, JPEG, WebP or SVG · click to {preview ? "replace" : "choose"}</span>
            </span>
          </button>
          {sc.fields.map(field)}
          {error && <p className="text-sm text-red-600 sm:col-span-2">{error}</p>}
        </div>
        <div className="flex items-center justify-between border-t border-zinc-100 px-6 py-4">
          {asset ? (
            <button type="button" className="btn-danger" onClick={remove} disabled={busy}>
              Delete
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={() => ref.current?.close()}>
              Cancel
            </button>
            <button className="btn-primary" disabled={busy}>
              {busy ? "Saving…" : asset ? "Save" : `Add ${sc.title}`}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Color and text-style dialogs (stored in brands.visual)
// ---------------------------------------------------------------------------------------------

function ModalShell({ kicker, title, onClose, onDelete, children, onSubmit, submitLabel, error }: {
  kicker: string;
  title: string;
  onClose: () => void;
  onDelete?: () => void;
  children: React.ReactNode;
  onSubmit: () => void;
  submitLabel: string;
  error: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} className="m-auto w-[min(560px,94vw)] rounded-xl p-0 shadow-2xl backdrop:bg-zinc-900/40">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className="flex items-center justify-between border-b border-zinc-100 px-6 py-4">
          <div>
            <div className="text-xs text-zinc-500">{kicker}</div>
            <div className="text-lg font-semibold">{title}</div>
          </div>
          <button type="button" className="btn" onClick={() => ref.current?.close()} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="grid gap-4 px-6 py-5 sm:grid-cols-2">
          {children}
          {error && <p className="text-sm text-red-600 sm:col-span-2">{error}</p>}
        </div>
        <div className="flex items-center justify-between border-t border-zinc-100 px-6 py-4">
          {onDelete ? (
            <button type="button" className="btn-danger" onClick={onDelete}>
              Delete
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn" onClick={() => ref.current?.close()}>
              Cancel
            </button>
            <button className="btn-primary">{submitLabel}</button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

function ColorDialog({ color, onSave, onDelete, onClose }: { color: BrandColor | null; onSave: (c: BrandColor) => Promise<string | null>; onDelete?: () => void; onClose: () => void }) {
  const [c, setC] = useState<BrandColor>(color ?? { id: uid(), name: "", hex: "#F97E34", role: "Primary" });
  const [error, setError] = useState("");
  return (
    <ModalShell
      kicker="Brand colors"
      title={color ? "Edit color" : "Add color"}
      onClose={onClose}
      onDelete={onDelete}
      submitLabel={color ? "Save" : "Add color"}
      error={error}
      onSubmit={async () => {
        if (!c.name.trim()) return setError("Name the color.");
        if (!/^#[0-9A-F]{6}$/i.test(c.hex)) return setError("Use a 6-digit HEX like #F97E34.");
        const e = await onSave({ ...c, hex: c.hex.toUpperCase() });
        if (e) setError(e);
      }}
    >
      <div className="sm:col-span-2">
        <label className="label" htmlFor="c-name">Name</label>
        <input id="c-name" className="input" value={c.name} placeholder="e.g. Flashblock Orange" onChange={(e) => setC({ ...c, name: e.target.value })} />
      </div>
      <div>
        <label className="label" htmlFor="c-hex">Color</label>
        <div className="flex gap-2">
          <input type="color" aria-label="Color picker" className="h-10 w-12 shrink-0 rounded-md border border-zinc-300 p-0.5" value={/^#[0-9A-F]{6}$/i.test(c.hex) ? c.hex : "#000000"} onChange={(e) => setC({ ...c, hex: e.target.value.toUpperCase() })} />
          <input id="c-hex" className="input font-mono" maxLength={7} value={c.hex} onChange={(e) => setC({ ...c, hex: e.target.value.toUpperCase() })} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="c-role">Role</label>
        <select id="c-role" className="input" value={c.role} onChange={(e) => setC({ ...c, role: e.target.value as BrandColor["role"] })}>
          {COLOR_ROLES.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </div>
      <p className="help sm:col-span-2">Roles decide which text/background pairs get a contrast check.</p>
    </ModalShell>
  );
}

function StyleDialog({ style, family, onSave, onDelete, onClose }: { style: TextStyle | null; family: string; onSave: (s: TextStyle) => Promise<string | null>; onDelete?: () => void; onClose: () => void }) {
  const [s, setS] = useState<TextStyle>(style ?? { id: uid(), role: "", sample: "", size: 32, weight: "700", tracking: 0, lineHeight: 1.2 });
  const [error, setError] = useState("");
  const num = (k: "size" | "tracking" | "lineHeight", label: string, step = 1) => (
    <div>
      <label className="label" htmlFor={`s-${k}`}>{label}</label>
      <input id={`s-${k}`} type="number" step={step} className="input" value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} />
    </div>
  );
  return (
    <ModalShell
      kicker="Typography"
      title={style ? "Edit text style" : "Add text style"}
      onClose={onClose}
      onDelete={onDelete}
      submitLabel={style ? "Save" : "Add text style"}
      error={error}
      onSubmit={async () => {
        if (!s.role.trim() || !s.sample.trim()) return setError("Role and sample text are required.");
        const e = await onSave(s);
        if (e) setError(e);
      }}
    >
      <div>
        <label className="label" htmlFor="s-role">Role</label>
        <input id="s-role" className="input" value={s.role} placeholder="e.g. Headline" onChange={(e) => setS({ ...s, role: e.target.value })} />
      </div>
      <div>
        <label className="label" htmlFor="s-sample">Sample text</label>
        <input id="s-sample" className="input" value={s.sample} placeholder="e.g. Earn your scroll" onChange={(e) => setS({ ...s, sample: e.target.value })} />
      </div>
      {num("size", "Size, px")}
      <div>
        <label className="label" htmlFor="s-weight">Weight</label>
        <select id="s-weight" className="input" value={s.weight} onChange={(e) => setS({ ...s, weight: e.target.value as TextStyle["weight"] })}>
          {["300", "400", "500", "600", "700", "800", "900"].map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
      </div>
      {num("tracking", "Tracking, %")}
      {num("lineHeight", "Line height", 0.05)}
      <div className="overflow-hidden rounded-lg border border-zinc-200 p-3 sm:col-span-2" style={{ fontFamily: family ? `'${family}', Inter, sans-serif` : undefined, fontSize: Math.min(s.size, 64), fontWeight: Number(s.weight), letterSpacing: `${s.tracking / 100}em`, lineHeight: s.lineHeight }}>
        {s.sample || "Sample"}
      </div>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------------------------

type Dialog =
  | { type: "asset"; kind: AssetKind; asset: KitAsset | null }
  | { type: "color"; color: BrandColor | null }
  | { type: "style"; style: TextStyle | null }
  | { type: "export" }
  | null;

export function VisualKit({ brandId, initialVisual, assets }: { brandId: string; initialVisual: BrandVisual; assets: KitAsset[] }) {
  const router = useRouter();
  const [visual, setVisual] = useState(initialVisual);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [toast, setToast] = useState("");
  const [shotFilter, setShotFilter] = useState("All");
  const [busy, setBusy] = useState("");
  const [, startTransition] = useTransition();

  // New server data after a save: take it (React's "reset state when a prop changes" pattern).
  const [seen, setSeen] = useState(initialVisual);
  if (seen !== initialVisual) {
    setSeen(initialVisual);
    setVisual(initialVisual);
  }
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 2000);
    return () => clearTimeout(t);
  }, [toast]);

  const of = (k: AssetKind) => assets.filter((a) => a.kind === k);
  const fontAsset = assets.find((a) => a.id === visual.typography.font_asset_id && a.kind === "font");

  // Live preview of the brand font: an uploaded file, or the Google font by name.
  useEffect(() => {
    const family = visual.typography.family;
    if (!family) return;
    if (fontAsset?.url) {
      const face = new FontFace(family, `url(${fontAsset.url})`);
      face.load().then((f) => document.fonts.add(f)).catch(() => undefined);
      return;
    }
    const id = `gf-${family.replace(/\W/g, "")}`;
    if (document.getElementById(id)) return;
    const l = document.createElement("link");
    l.id = id;
    l.rel = "stylesheet";
    l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@300;400;500;600;700;800;900&display=swap`;
    document.head.appendChild(l);
  }, [visual.typography.family, fontAsset?.url]);

  async function persist(next: BrandVisual, msg: string): Promise<string | null> {
    const prev = visual;
    setVisual(next);
    const r: KitResult = await saveVisual(next);
    if (r.error) {
      setVisual(prev);
      setToast(r.error);
      return r.error;
    }
    setToast(msg);
    startTransition(() => router.refresh());
    return null;
  }

  const closeDialog = (msg?: string) => {
    setDialog(null);
    if (msg) {
      setToast(msg);
      startTransition(() => router.refresh());
    }
  };

  async function quickUpload(kind: AssetKind, meta: Record<string, unknown>, accept = IMAGE_ACCEPT) {
    const [file] = await pickFile(accept);
    if (!file) return;
    setBusy(kind + String(meta.variant ?? ""));
    try {
      const up = await uploadFile(brandId, file);
      const r = await saveAsset({ kind, label: file.name.replace(/\.\w+$/, ""), meta, storage_path: up.path, mime: up.mime });
      if (r.error) throw new Error(r.error);
      closeDialog("Uploaded");
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function uploadIcons() {
    const files = await pickFile("image/svg+xml,image/png", true);
    if (!files.length) return;
    setBusy("icons");
    try {
      for (const f of files) {
        const up = await uploadFile(brandId, f);
        const r = await saveAsset({ kind: "icon", label: f.name.replace(/\.\w+$/, ""), meta: {}, storage_path: up.path, mime: up.mime });
        if (r.error) throw new Error(r.error);
      }
      closeDialog(`${files.length} icon${files.length === 1 ? "" : "s"} added`);
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function uploadFont() {
    const [file] = await pickFile(FONT_EXTENSIONS.map((e) => `.${e}`).join(","));
    if (!file) return;
    setBusy("font");
    try {
      const family = file.name.replace(/\.\w+$/, "").replace(/[-_ ]?(Regular|Bold|Medium|Variable|VF|Book|Roman).*$/i, "").replace(/[^A-Za-z0-9 -]/g, " ").trim() || "Brand Font";
      const face = new FontFace(family, await file.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      const up = await uploadFile(brandId, file);
      const r = await saveAsset({ kind: "font", label: file.name, meta: { family }, storage_path: up.path, mime: up.mime });
      if (r.error || !r.id) throw new Error(r.error ?? "Couldn't save the font");
      await persist({ ...visual, typography: { ...visual.typography, family, font_asset_id: r.id } }, `Font loaded: ${family}`);
    } catch (e) {
      setToast((e as Error).message.includes("FontFace") ? "Couldn’t read that font file" : (e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const readiness = useMemo(() => visualReadiness(visual, assets), [visual, assets]);
  const ready = readiness.filter((r) => r.ok).length;
  const pairs = colorPairs(visual.colors);
  const fontStack = visual.typography.family ? `'${visual.typography.family}', Inter, sans-serif` : "Inter, sans-serif";
  const shots = of("screenshot");
  const cats = ["All", ...new Set(shots.map((s) => String(s.meta.category ?? "")).filter(Boolean))];
  const shownShots = shots.filter((s) => shotFilter === "All" || s.meta.category === shotFilter);
  const iconSlot = (kind: AssetKind, variant: string | null, label: string, sub: string, radius: string) => {
    const a = assets.find((x) => x.kind === kind && (variant === null || x.meta.variant === variant));
    const key = kind + (variant ?? "");
    if (!a)
      return <Empty key={key} title={busy === key ? "Uploading…" : label} sub={sub} onClick={() => quickUpload(kind, variant ? { variant } : {}, kind === "app_store_badge" ? "image/svg+xml,image/png" : IMAGE_ACCEPT)} />;
    return (
      <div key={key} className="flex flex-col gap-1.5">
        <div className="flex h-36 items-center justify-center rounded-md bg-[#F4F2EF]">
          {/* eslint-disable-next-line @next/next/no-img-element -- signed Storage URL */}
          <img src={a.url ?? ""} alt={label} className="size-24 object-contain" style={{ borderRadius: radius }} />
        </div>
        <b className="text-sm">{label}</b>
        <span className="font-mono text-[11px] text-zinc-500">{`{{asset:${a.key}}}`}</span>
        <div className="flex gap-1.5">
          <button type="button" className="btn !py-1 text-xs" onClick={() => quickUpload(kind, variant ? { variant } : {})}>
            Replace
          </button>
          <button type="button" className="btn-danger !py-1 text-xs" onClick={async () => { const r = await deleteAsset(a.id); closeDialog(r.error ?? "Removed"); }}>
            Remove
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-6">
        {/* Logo */}
        <Section id="logo" title="Logo" sub="All variants Claude may place on a slide. SVG preferred." action={<button type="button" className="btn" onClick={() => setDialog({ type: "asset", kind: "logo", asset: null })}>Add variant</button>}>
          {of("logo").length === 0 ? (
            <Empty title="Add your first logo variant" sub="SVG or PNG · e.g. full logo, mark only, dark version" onClick={() => setDialog({ type: "asset", kind: "logo", asset: null })} />
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {of("logo").map((a) => (
                <button key={a.id} type="button" onClick={() => setDialog({ type: "asset", kind: "logo", asset: a })} className="flex flex-col gap-1.5 rounded-lg border border-zinc-200 p-2.5 text-left hover:border-zinc-400">
                  <Thumb url={a.url} alt={a.label} className="h-28 border border-zinc-100 p-3" bg={String(a.meta.bg ?? "#FFFFFF")} />
                  <b className="text-sm">{a.label}</b>
                  <span className="text-xs text-zinc-600">{String(a.meta.useOn ?? "")}</span>
                  <span className="font-mono text-[11px] text-zinc-400">{a.key}</span>
                </button>
              ))}
              <AddTile label="Add variant" onClick={() => setDialog({ type: "asset", kind: "logo", asset: null })} />
            </div>
          )}
          <div className="space-y-2.5 border-t border-zinc-100 pt-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold">Placement rules</span>
              <span className="flex items-center gap-2 text-sm font-medium">
                Required on every post
                <Switch on={visual.logo.required} label="Logo required on every post" onClick={() => persist({ ...visual, logo: { ...visual.logo, required: !visual.logo.required } }, visual.logo.required ? "Logo optional" : "Logo required on every post")} />
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {visual.logo.rules.map((r, i) => (
                <Tag key={r + i} onRemove={() => persist({ ...visual, logo: { ...visual.logo, rules: visual.logo.rules.filter((_, j) => j !== i) } }, "Rule removed")}>
                  {r}
                </Tag>
              ))}
              <InlineAdd placeholder="Add rule, e.g. top-left, min 20px" onAdd={(v) => persist({ ...visual, logo: { ...visual.logo, rules: [...visual.logo.rules, v] } }, "Rule added")} />
            </div>
          </div>
        </Section>

        {/* App icon & badge */}
        <Section id="icon" title="App icon & store badge" sub="Used on CTA slides and “download” frames.">
          <div className="grid gap-3 md:grid-cols-3">
            {iconSlot("app_icon", "rounded", "App icon · rounded", "1024 × 1024 PNG", "22%")}
            {iconSlot("app_icon", "square", "App icon · square", "1024 × 1024 PNG, unmasked", "0")}
            {iconSlot("app_store_badge", null, "App Store badge", "Apple’s official SVG — Claude never draws it", "0")}
          </div>
        </Section>

        {/* Colors */}
        <Section id="colors" title="Brand colors" sub="Each color has a role. Templates using colors outside this palette are sent back to Claude to fix." action={<button type="button" className="btn" onClick={() => setDialog({ type: "color", color: null })}>Add color</button>}>
          {visual.colors.length === 0 ? (
            <Empty title="Add your first brand color" sub="Name, HEX and role — e.g. Primary, Text, Background" onClick={() => setDialog({ type: "color", color: null })} />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                {visual.colors.map((c) => (
                  <button key={c.id} type="button" onClick={() => setDialog({ type: "color", color: c })} className="overflow-hidden rounded-lg border border-zinc-200 text-left hover:border-zinc-400" aria-label={`Edit ${c.name}`}>
                    <div className="h-20 border-b border-zinc-100" style={{ background: c.hex }} />
                    <div className="flex flex-col gap-1 px-3 py-2.5">
                      <b className="text-sm">{c.name}</b>
                      <span className="font-mono text-[11px] text-zinc-500">{c.hex}</span>
                      <span className="self-start"><Tag>{c.role}</Tag></span>
                    </div>
                  </button>
                ))}
                <AddTile label="Add color" onClick={() => setDialog({ type: "color", color: null })} className="min-h-40" />
              </div>
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">Text / background pairs · contrast computed</div>
                {pairs.length === 0 ? (
                  <p className="help">Pairs appear once you have a text color (role Text, Accent…) and a background color (role Background, Surface…).</p>
                ) : (
                  <div className="grid gap-3 md:grid-cols-3">
                    {pairs.map((p) => (
                      <div key={p.text.id + p.background.id} className="flex items-center gap-3 rounded-lg border border-zinc-200 p-2.5">
                        <div className="flex size-13 shrink-0 items-center justify-center rounded-md border border-zinc-100 text-2xl font-extrabold" style={{ background: p.background.hex, color: p.text.hex }}>
                          Aa
                        </div>
                        <div className="min-w-0">
                          <b className="text-sm">{p.text.name} on {p.background.name}</b>
                          <div className="mt-1 flex items-center gap-1.5">
                            <span className="font-mono text-[11px]">{p.ratio.toFixed(1)}:1</span>
                            <Tag tone={p.level === "all" ? "ok" : p.level === "large" ? "warn" : "bad"}>{CONTRAST_LABELS[p.level]}</Tag>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </Section>

        {/* Typography */}
        <Section id="type" title="Typography" sub="Your font and the text styles Claude assigns on slides." action={<button type="button" className="btn" onClick={() => setDialog({ type: "style", style: null })}>Add text style</button>}>
          <div className="flex flex-wrap items-center gap-5 rounded-lg border border-zinc-200 p-4">
            <div className="text-6xl font-extrabold leading-none tracking-tight" style={{ fontFamily: fontStack, color: visual.typography.family ? undefined : "#C8C8C8" }}>
              Aa
            </div>
            <div className="flex min-w-56 flex-1 flex-col gap-1.5">
              <label className="label !mb-0 text-xs" htmlFor="font-family">Font family</label>
              <input
                id="font-family"
                key={visual.typography.family}
                className="input"
                defaultValue={visual.typography.family}
                placeholder="Google Font name, e.g. Inter — or upload a file"
                onBlur={(e) => {
                  const family = e.target.value.trim();
                  if (family !== visual.typography.family) persist({ ...visual, typography: { ...visual.typography, family, font_asset_id: null } }, family ? `Font: ${family}` : "Font cleared");
                }}
              />
              <span className="help">{fontAsset ? <>Uploaded: <span className="font-mono">{fontAsset.label}</span></> : "No font file uploaded: Claude loads it from Google Fonts."}</span>
            </div>
            <button type="button" className="btn" onClick={uploadFont} disabled={busy === "font"}>
              {busy === "font" ? "Uploading…" : "Upload .woff2 / .ttf"}
            </button>
          </div>
          {visual.typography.styles.length === 0 ? (
            <Empty title="Add your first text style" sub="e.g. Big number, Headline, Body, Caption" onClick={() => setDialog({ type: "style", style: null })} />
          ) : (
            <div>
              {visual.typography.styles.map((s) => (
                <button key={s.id} type="button" onClick={() => setDialog({ type: "style", style: s })} className="flex w-full items-center gap-5 border-t border-zinc-100 px-1 py-3.5 text-left hover:bg-zinc-50">
                  <div className="w-32 shrink-0">
                    <b className="text-sm">{s.role}</b>
                    <div className="font-mono text-[11px] text-zinc-500">{s.size} / {s.weight} / {s.tracking}% / {s.lineHeight}</div>
                  </div>
                  <div className="min-w-0 break-words" style={{ fontFamily: fontStack, fontSize: Math.min(s.size, 96), fontWeight: Number(s.weight), letterSpacing: `${s.tracking / 100}em`, lineHeight: s.lineHeight }}>
                    {s.sample}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Section>

        {/* Screenshots */}
        <Section id="shots" title="App screenshots" sub="Real screens only. Claude places these into device mockups and never draws its own UI." action={<button type="button" className="btn" onClick={() => setDialog({ type: "asset", kind: "screenshot", asset: null })}>Add screenshot</button>}>
          {shots.length === 0 ? (
            <Empty title="Add your first screenshot" sub="PNG from the device, e.g. 1290 × 2796 · then describe what it shows" onClick={() => setDialog({ type: "asset", kind: "screenshot", asset: null })} />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {cats.map((c) => (
                  <button key={c} type="button" onClick={() => setShotFilter(c)} className={`rounded-full border px-3 py-1 text-xs font-medium ${shotFilter === c ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white"}`}>
                    {c} · {c === "All" ? shots.length : shots.filter((s) => s.meta.category === c).length}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {shownShots.map((a) => {
                  const m = a.meta as Record<string, string | boolean>;
                  return (
                    <button key={a.id} type="button" onClick={() => setDialog({ type: "asset", kind: "screenshot", asset: a })} className={`flex flex-col gap-1.5 rounded-lg border border-zinc-200 p-2.5 text-left hover:border-zinc-400 ${m.outdated ? "bg-orange-50/60" : ""}`}>
                      <Thumb url={a.url} alt={a.label} className={`h-56 ${m.outdated ? "opacity-45" : ""}`} />
                      <b className="text-xs leading-snug">{a.label}</b>
                      <div className="flex flex-wrap gap-1">
                        {[m.category, m.locale, m.theme, m.version && `v${m.version}`].filter(Boolean).map((t) => (
                          <Tag key={String(t)}>{String(t)}</Tag>
                        ))}
                      </div>
                      {m.outdated && <span className="text-[11px] font-semibold text-orange-800">Outdated — skipped by Claude</span>}
                    </button>
                  );
                })}
                <AddTile label="Add screenshot" onClick={() => setDialog({ type: "asset", kind: "screenshot", asset: null })} className="min-h-72" />
              </div>
            </>
          )}
        </Section>

        {/* Mockups */}
        <Section id="mockups" title="Device mockups" sub="Phone frames Claude places screenshots into." action={<button type="button" className="btn" onClick={() => setDialog({ type: "asset", kind: "mockup", asset: null })}>Add mockup</button>}>
          {of("mockup").length === 0 ? (
            <Empty title="Add your first device mockup" sub="PNG frame with a transparent screen — e.g. iPhone front, tilted, two phones" onClick={() => setDialog({ type: "asset", kind: "mockup", asset: null })} />
          ) : (
            <div className="grid gap-3 md:grid-cols-3">
              {of("mockup").map((a) => (
                <button key={a.id} type="button" onClick={() => setDialog({ type: "asset", kind: "mockup", asset: a })} className="flex flex-col gap-1.5 rounded-lg border border-zinc-200 p-2.5 text-left hover:border-zinc-400">
                  <Thumb url={a.url} alt={a.label} className="h-56" />
                  <b className="text-sm">{a.label}</b>
                  <span className="text-xs text-zinc-600">{String(a.meta.use ?? "")}</span>
                </button>
              ))}
              <AddTile label="Add mockup" onClick={() => setDialog({ type: "asset", kind: "mockup", asset: null })} />
            </div>
          )}
        </Section>

        {/* References */}
        <Section id="refs" title="Reference designs" sub="Posts Claude should match — and examples it must avoid. Add a note on why." action={<button type="button" className="btn" onClick={() => setDialog({ type: "asset", kind: "reference", asset: null })}>Add reference</button>}>
          {of("reference").length === 0 ? (
            <Empty title="Add your first reference" sub="Upload a post you like (or one Claude must avoid) and say why" onClick={() => setDialog({ type: "asset", kind: "reference", asset: null })} />
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {of("reference").map((a) => {
                const good = a.meta.type !== "avoid";
                return (
                  <button key={a.id} type="button" onClick={() => setDialog({ type: "asset", kind: "reference", asset: a })} className="flex flex-col gap-1.5 rounded-lg border border-zinc-200 p-2.5 text-left hover:border-zinc-400">
                    <Thumb url={a.url} alt={String(a.meta.note ?? "")} className={`aspect-[4/5] ${good ? "" : "outline outline-2 -outline-offset-2 outline-red-700"}`} />
                    <span className="self-start"><Tag tone={good ? "ok" : "bad"}>{good ? "Match this" : "Don’t do this"}</Tag></span>
                    <span className="text-xs text-zinc-600">{String(a.meta.note ?? "")}</span>
                  </button>
                );
              })}
              <AddTile label="Add reference" onClick={() => setDialog({ type: "asset", kind: "reference", asset: null })} />
            </div>
          )}
        </Section>

        {/* Templates */}
        <Section id="templates" title="Slide templates" sub="Layouts Claude fills in, with named slots." action={<button type="button" className="btn" onClick={() => setDialog({ type: "asset", kind: "template", asset: null })}>Add template</button>}>
          {of("template").length === 0 ? (
            <Empty title="Add your first slide template" sub="Name the layout and its slots — e.g. Cover: number, headline, subline" onClick={() => setDialog({ type: "asset", kind: "template", asset: null })} />
          ) : (
            <div className="grid grid-cols-3 gap-3 md:grid-cols-6">
              {of("template").map((a) => (
                <button key={a.id} type="button" onClick={() => setDialog({ type: "asset", kind: "template", asset: a })} className="flex flex-col gap-1.5 rounded-lg border border-zinc-200 p-2 text-left hover:border-zinc-400">
                  <Thumb url={a.url} alt={a.label} className="aspect-[4/5]" />
                  <b className="text-xs">{a.label}</b>
                  <span className="text-[11px] text-zinc-500">{String(a.meta.slots ?? "")}</span>
                </button>
              ))}
              <AddTile label="Add" onClick={() => setDialog({ type: "asset", kind: "template", asset: null })} />
            </div>
          )}
        </Section>

        {/* Graphics */}
        <Section id="graphics" title="Graphic elements & imagery" sub="Icons and rules for imagery." action={<button type="button" className="btn" onClick={uploadIcons} disabled={busy === "icons"}>{busy === "icons" ? "Uploading…" : "Upload icons"}</button>}>
          {of("icon").length === 0 ? (
            <Empty title="Upload your icon set" sub="SVG files — one icon per file" onClick={uploadIcons} />
          ) : (
            <div className="flex flex-wrap gap-3">
              {of("icon").map((a) => (
                <div key={a.id} title={`${a.label} · {{asset:${a.key}}}`} className="relative flex size-14 items-center justify-center rounded-lg border border-zinc-200">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed Storage URL */}
                  <img src={a.url ?? ""} alt={a.label} className="size-7" />
                  <button type="button" aria-label={`Remove ${a.label}`} onClick={async () => { const r = await deleteAsset(a.id); closeDialog(r.error ?? "Removed"); }} className="absolute -right-2 -top-2 size-5 rounded-full border border-zinc-200 bg-white text-[10px]">
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {(["allowed", "notAllowed"] as const).map((k) => (
              <div key={k} className="flex flex-col gap-2.5 rounded-lg border border-zinc-200 p-3.5">
                <b className={`text-sm ${k === "allowed" ? "text-emerald-800" : "text-red-800"}`}>{k === "allowed" ? "Allowed" : "Not allowed"}</b>
                <div className="flex flex-wrap items-center gap-2">
                  {visual.imagery[k].map((r, i) => (
                    <Tag key={r + i} onRemove={() => persist({ ...visual, imagery: { ...visual.imagery, [k]: visual.imagery[k].filter((_, j) => j !== i) } }, "Removed")}>
                      {r}
                    </Tag>
                  ))}
                  <InlineAdd placeholder={k === "allowed" ? "e.g. App screenshots in mockups" : "e.g. Stock photos of people"} onAdd={(v) => persist({ ...visual, imagery: { ...visual.imagery, [k]: [...visual.imagery[k], v] } }, "Added")} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <aside className="flex w-full flex-[1_1_300px] flex-col gap-6 lg:sticky lg:top-6 lg:max-w-[360px]">
        <section className="card space-y-4">
          <div>
            <h2 className="font-semibold">Visual kit readiness</h2>
            <p className="text-xs text-zinc-500">{ready} of {readiness.length} ready</p>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-100">
            <div className="h-full bg-zinc-900 transition-all" style={{ width: `${(ready / readiness.length) * 100}%` }} />
          </div>
          <div className="flex flex-col gap-2.5">
            {readiness.map((r) => (
              <a key={r.key} href={`#sec-${r.section}`} className="flex items-center gap-2.5 text-sm">
                <span className={`flex size-5 items-center justify-center rounded-full text-[11px] font-bold ${r.ok ? "bg-emerald-50 text-emerald-800" : "bg-zinc-100 text-zinc-400"}`}>{r.ok ? "✓" : "–"}</span>
                <span className="flex-1">{r.label}</span>
                <span className={`text-xs ${r.ok ? "text-zinc-500" : r.note === "Empty" ? "text-zinc-400" : "text-orange-800"}`}>{r.note}</span>
              </a>
            ))}
          </div>
        </section>
        <section className="card space-y-3 text-sm text-zinc-700">
          <h2 className="font-semibold text-zinc-900">How Claude uses this</h2>
          <p>Picks every asset by its <b>description</b>: write what it shows and when to use it.</p>
          <p>Uses uploaded screenshots and logos <b>as-is</b>. It never redraws UI, logos or store badges.</p>
          <p>Colors and fonts are <b>enforced</b>: templates with off-palette colors, or without a required logo, go back to Claude to fix.</p>
          <p><b>Outdated</b> screenshots are skipped until replaced.</p>
          <p className="text-xs text-zinc-500">Changes apply to templates built or rebuilt from now on, and to new posts.</p>
          <button type="button" className="btn w-full" onClick={() => setDialog({ type: "export" })}>
            Export JSON
          </button>
        </section>
      </aside>

      {dialog?.type === "asset" && <AssetDialog brandId={brandId} kind={dialog.kind} asset={dialog.asset} onClose={closeDialog} />}
      {dialog?.type === "color" && (
        <ColorDialog
          color={dialog.color}
          onClose={() => setDialog(null)}
          onDelete={dialog.color ? () => { const id = dialog.color!.id; setDialog(null); void persist({ ...visual, colors: visual.colors.filter((c) => c.id !== id) }, "Deleted"); } : undefined}
          onSave={async (c) => {
            const colors = dialog.color ? visual.colors.map((x) => (x.id === c.id ? c : x)) : [...visual.colors, c];
            const e = await persist({ ...visual, colors }, dialog.color ? "Saved" : "Added");
            if (!e) setDialog(null);
            return e;
          }}
        />
      )}
      {dialog?.type === "style" && (
        <StyleDialog
          style={dialog.style}
          family={visual.typography.family}
          onClose={() => setDialog(null)}
          onDelete={dialog.style ? () => { const id = dialog.style!.id; setDialog(null); void persist({ ...visual, typography: { ...visual.typography, styles: visual.typography.styles.filter((s) => s.id !== id) } }, "Deleted"); } : undefined}
          onSave={async (s) => {
            const styles = dialog.style ? visual.typography.styles.map((x) => (x.id === s.id ? s : x)) : [...visual.typography.styles, s];
            const e = await persist({ ...visual, typography: { ...visual.typography, styles } }, dialog.style ? "Saved" : "Added");
            if (!e) setDialog(null);
            return e;
          }}
        />
      )}
      {dialog?.type === "export" && <ExportDialog json={JSON.stringify(brandKitPayload(visual, assets), null, 2)} onClose={() => setDialog(null)} />}

      <div role="status" className={`pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm text-white transition-opacity ${toast ? "opacity-100" : "opacity-0"}`}>
        {toast}
      </div>
    </div>
  );
}

function ExportDialog({ json, onClose }: { json: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} className="m-auto w-[min(720px,94vw)] rounded-xl p-0 shadow-2xl backdrop:bg-zinc-900/40">
      <div className="flex items-center justify-between border-b border-zinc-100 px-6 py-4">
        <div className="text-lg font-semibold">Brand kit payload</div>
        <button type="button" className="btn" onClick={() => ref.current?.close()} aria-label="Close">
          ✕
        </button>
      </div>
      <pre className="m-6 max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-900 p-4 font-mono text-xs text-zinc-100">{json}</pre>
      <div className="flex items-center justify-between border-t border-zinc-100 px-6 py-4">
        <span className="text-xs text-zinc-500">What the generator receives. Outdated screenshots are excluded.</span>
        <button
          type="button"
          className="btn-primary"
          onClick={async () => {
            await navigator.clipboard.writeText(json);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </dialog>
  );
}
