"use client";
import { useState } from "react";
import { Spinner } from "@/components/spinner";
import { createClient } from "@/lib/supabase/browser";
import { createBrief } from "./actions";

type Acc = { id: string; handle: string; platform: string; locale: string; status: string };

const ALLOWED: Record<string, "image" | "video"> = {
  "image/jpeg": "image",
  "video/mp4": "video",
  "video/quicktime": "video",
};

function safeName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(-80);
}

export function UploadForm({ userId, accounts }: { userId: string; accounts: Acc[] }) {
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set(accounts.filter((a) => a.status === "connected").map((a) => a.id)));
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bad = files.filter((f) => !ALLOWED[f.type]);
  const videos = files.filter((f) => ALLOWED[f.type] === "video").length;
  const shapeError =
    files.length > 10
      ? "At most 10 items in a carousel."
      : bad.length
        ? `Instagram accepts JPEG images and MP4/MOV video only (${bad.map((f) => f.name).join(", ")}).`
        : null;
  const kind = files.length > 1 ? "carousel" : videos ? "reel" : files.length ? "image" : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!files.length || shapeError) return;
    const briefId = crypto.randomUUID();
    const supabase = createClient();
    const media: { path: string; mime: "image/jpeg" | "video/mp4" | "video/quicktime"; kind: "image" | "video" }[] = [];
    try {
      for (const [i, f] of files.entries()) {
        setBusy(`Uploading ${i + 1}/${files.length}…`);
        const path = `${userId}/${briefId}/${String(i + 1).padStart(2, "0")}-${safeName(f.name)}`;
        const { error: upErr } = await supabase.storage.from("media").upload(path, f, { contentType: f.type, upsert: false });
        if (upErr) throw new Error(`${f.name}: ${upErr.message}`);
        media.push({ path, mime: f.type as (typeof media)[number]["mime"], kind: ALLOWED[f.type]! });
      }
      setBusy("Creating brief…");
      const r = await createBrief({ briefId, title, notes, media, accountIds: [...selected] });
      if (r?.error) throw new Error(r.error);
    } catch (err) {
      setError((err as Error).message);
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-4">
      <div>
        <label className="label">Media</label>
        <input
          type="file"
          multiple
          accept="image/jpeg,video/mp4,video/quicktime"
          className="block w-full text-sm"
          onChange={(e) => setFiles([...(e.target.files ?? [])])}
        />
        <p className="help">
          {kind ? `Will post as: ${kind}${kind === "carousel" ? ` (${files.length} items)` : ""}.` : "JPEG images or one MP4/MOV video. Order is kept for carousels."}
        </p>
        {shapeError && <p className="mt-1 text-sm text-red-600">{shapeError}</p>}
      </div>
      <div>
        <label className="label">Title (internal)</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Exam week streak screenshot" />
      </div>
      <div>
        <label className="label">Notes for Claude</label>
        <textarea
          className="input min-h-24"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="What's in the media, the angle/hook you want, anything to mention or avoid. For videos this is all Claude sees."
        />
      </div>
      <div>
        <label className="label">Post to</label>
        <div className="space-y-1">
          {accounts.map((a) => (
            <label key={a.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={selected.has(a.id)}
                onChange={(e) => {
                  const s = new Set(selected);
                  if (e.target.checked) s.add(a.id);
                  else s.delete(a.id);
                  setSelected(s);
                }}
              />
              @{a.handle} <span className="text-zinc-500">· {a.locale}</span>
              {a.status !== "connected" && <span className="text-xs text-red-600">({a.status.replace("_", " ")})</span>}
            </label>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={!files.length || !!shapeError || selected.size === 0 || !!busy}>
          {busy && <Spinner />}
          {busy ?? "Generate captions"}
        </button>
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </form>
  );
}
