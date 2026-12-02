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

/** Instagram's limits for reels published through the API. */
const REEL_MIN_S = 3;
const REEL_MAX_S = 15 * 60;
/** Supabase's default upload limit; the project's own limit may be higher. */
const STORAGE_DEFAULT_LIMIT_MB = 50;
/** Where in the video the frames are taken (share of its length). The first is the default cover. */
const FRAME_AT = [0.02, 0.33, 0.66, 0.95];

type Frame = { blob: Blob; url: string; at: number };
type Reel = { url: string; duration: number; width: number; height: number; frames: Frame[]; frameError: string | null };

function safeName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(-80);
}

const fileSize = (bytes: number) =>
  bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function waitFor(video: HTMLVideoElement, event: "loadeddata" | "seeked"): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out reading the video")), 15_000);
    video.addEventListener(event, () => (clearTimeout(timer), resolve()), { once: true });
    video.addEventListener("error", () => (clearTimeout(timer), reject(new Error("This browser can't read the video"))), { once: true });
  });
}

/** Reads the video's length and size, and takes a few JPEG frames from it (at most 1080 px wide). */
async function readVideo(file: File): Promise<Reel> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  const reel: Reel = { url, duration: 0, width: 0, height: 0, frames: [], frameError: null };
  try {
    await waitFor(video, "loadeddata");
    reel.duration = video.duration;
    reel.width = video.videoWidth;
    reel.height = video.videoHeight;
    if (!reel.width || !reel.height) throw new Error("This browser can't show the video's picture");
    const scale = Math.min(1, 1080 / reel.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(reel.width * scale);
    canvas.height = Math.round(reel.height * scale);
    const ctx = canvas.getContext("2d")!;
    for (const share of FRAME_AT) {
      const at = Math.min(Math.max(reel.duration - 0.05, 0), Math.max(0.1, reel.duration * share));
      video.currentTime = at;
      await waitFor(video, "seeked");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
      if (blob) reel.frames.push({ blob, url: URL.createObjectURL(blob), at });
    }
  } catch (e) {
    reel.frameError = (e as Error).message;
  }
  return reel;
}

function forget(reel: Reel | null) {
  if (!reel) return;
  URL.revokeObjectURL(reel.url);
  for (const f of reel.frames) URL.revokeObjectURL(f.url);
}

/** Supabase answers "The object exceeded the maximum allowed size" when a file is over the limit. */
function uploadMessage(name: string, message: string) {
  return /maximum allowed size|too large|413/i.test(message)
    ? `${name} is larger than your storage's upload limit (${STORAGE_DEFAULT_LIMIT_MB} MB unless you raised it). Export a smaller file, or raise the limit in Supabase → Storage → Settings.`
    : `${name}: ${message}`;
}

export function UploadForm({ userId, accounts }: { userId: string; accounts: Acc[] }) {
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set(accounts.filter((a) => a.status === "connected").map((a) => a.id)));
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reel, setReel] = useState<Reel | null>(null);
  const [reading, setReading] = useState(false);
  /** Index of the frame used as cover, or "custom" for an uploaded image. */
  const [cover, setCover] = useState<number | "custom">(0);
  const [customCover, setCustomCover] = useState<{ file: File; url: string } | null>(null);
  const [dragging, setDragging] = useState(false);

  const bad = files.filter((f) => !ALLOWED[f.type]);
  const videos = files.filter((f) => ALLOWED[f.type] === "video").length;
  const kind = files.length > 1 ? "carousel" : videos ? "reel" : files.length ? "image" : null;
  const reelError =
    kind === "reel" && reel && !reel.frameError
      ? reel.duration < REEL_MIN_S
        ? `Reels must be at least ${REEL_MIN_S} seconds long (this one is ${reel.duration.toFixed(1)} s).`
        : reel.duration > REEL_MAX_S
          ? `Instagram takes reels of up to 15 minutes through the API (this one is ${mmss(reel.duration)}).`
          : null
      : null;
  const shapeError =
    files.length > 10
      ? "At most 10 items in a carousel."
      : bad.length
        ? `Instagram accepts JPEG images and MP4/MOV video only (${bad.map((f) => f.name).join(", ")}).`
        : reelError;
  const reelWarnings: string[] = [];
  if (kind === "reel" && files[0]) {
    const mb = files[0].size / 1_048_576;
    if (mb > STORAGE_DEFAULT_LIMIT_MB)
      reelWarnings.push(
        `${mb.toFixed(0)} MB is over Supabase's default upload limit of ${STORAGE_DEFAULT_LIMIT_MB} MB. If the upload fails, export a smaller file or raise the limit in Supabase → Storage → Settings.`,
      );
    if (reel && reel.width && Math.abs(reel.width / reel.height - 9 / 16) > 0.02)
      reelWarnings.push(
        `The video is ${reel.width}×${reel.height}, not 9:16. Reels fill the screen at 9:16 (e.g. 1080×1920); other shapes get cropped or bars.`,
      );
  }

  async function pickFiles(list: File[]) {
    setFiles(list);
    setError(null);
    forget(reel);
    setReel(null);
    setCover(0);
    setCustomCover(null);
    if (list.length === 1 && ALLOWED[list[0]!.type] === "video") {
      setReading(true);
      setReel(await readVideo(list[0]!));
      setReading(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!files.length || shapeError || reading) return;
    const briefId = crypto.randomUUID();
    const supabase = createClient();
    const media: { path: string; mime: "image/jpeg" | "video/mp4" | "video/quicktime"; kind: "image" | "video" }[] = [];
    const frames: { path: string; mime: "image/jpeg"; kind: "image" }[] = [];
    let coverPath: string | null = null;
    const put = async (path: string, body: Blob, contentType: string, name: string) => {
      const { error: upErr } = await supabase.storage.from("media").upload(path, body, { contentType, upsert: false });
      if (upErr) throw new Error(uploadMessage(name, upErr.message));
    };
    try {
      for (const [i, f] of files.entries()) {
        setBusy(kind === "reel" ? "Uploading the video…" : `Uploading ${i + 1}/${files.length}…`);
        const path = `${userId}/${briefId}/${String(i + 1).padStart(2, "0")}-${safeName(f.name)}`;
        await put(path, f, f.type, f.name);
        media.push({ path, mime: f.type as (typeof media)[number]["mime"], kind: ALLOWED[f.type]! });
      }
      if (kind === "reel" && reel) {
        setBusy("Uploading frames and cover…");
        for (const [i, f] of reel.frames.entries()) {
          const path = `${userId}/${briefId}/frame-${i + 1}.jpg`;
          await put(path, f.blob, "image/jpeg", `Frame ${i + 1}`);
          frames.push({ path, mime: "image/jpeg", kind: "image" });
        }
        if (cover === "custom" && customCover) {
          coverPath = `${userId}/${briefId}/cover-${safeName(customCover.file.name)}`;
          await put(coverPath, customCover.file, "image/jpeg", customCover.file.name);
        } else if (typeof cover === "number") {
          coverPath = frames[cover]?.path ?? null;
        }
      }
      setBusy("Creating brief…");
      const r = await createBrief({ briefId, title, notes, media, frames, coverPath, accountIds: [...selected] });
      if (r?.error) throw new Error(r.error);
    } catch (err) {
      setError((err as Error).message);
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-4">
      <div>
        <div className="label">Media</div>
        <label
          className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center focus-within:ring-2 focus-within:ring-indigo-500 ${
            dragging ? "border-indigo-500 bg-indigo-50" : "border-zinc-300 bg-zinc-50 hover:border-indigo-400 hover:bg-indigo-50/50"
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void pickFiles([...e.dataTransfer.files]);
          }}
        >
          <span className="btn-primary">{files.length ? "Choose other files" : "Choose a video or images"}</span>
          <span className="text-xs text-zinc-500">or drop them here · one MP4/MOV for a reel, JPEGs for a post or carousel</span>
          <input
            type="file"
            multiple
            accept="image/jpeg,video/mp4,video/quicktime"
            className="sr-only"
            onChange={(e) => {
              void pickFiles([...(e.target.files ?? [])]);
              e.target.value = ""; // picking the same file again still counts as a change
            }}
          />
        </label>
        {files.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {files.map((f) => (
              <span key={f.name + f.size} className="text-zinc-700">
                {f.name} <span className="text-zinc-400">· {fileSize(f.size)}</span>
              </span>
            ))}
            <button type="button" className="text-xs text-zinc-500 underline hover:text-zinc-800" onClick={() => void pickFiles([])}>
              Clear
            </button>
          </div>
        )}
        <p className="help">
          {kind
            ? `Will post as: ${kind}${kind === "carousel" ? ` (${files.length} items)` : ""}${reel && !reel.frameError ? ` · ${mmss(reel.duration)} · ${reel.width}×${reel.height}` : ""}.`
            : "For a carousel, the files keep the order you pick them in."}
        </p>
        {shapeError && <p className="mt-1 text-sm text-red-600">{shapeError}</p>}
        {reelWarnings.map((w) => (
          <p key={w} className="mt-1 text-sm text-amber-700">
            {w}
          </p>
        ))}
      </div>

      {kind === "reel" && (reading || reel) && (
        <div className="space-y-2">
          <label className="label">Cover</label>
          {reading && (
            <p className="flex items-center gap-2 text-sm text-zinc-500">
              <Spinner /> Reading the video…
            </p>
          )}
          {reel?.frameError && (
            <p className="text-sm text-amber-700">
              Couldn&apos;t take frames from this video in the browser ({reel.frameError}). Claude will write the caption from your
              notes only, and Instagram picks the cover. MP4 (H.264) works best.
            </p>
          )}
          {reel && !reel.frameError && (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <video src={reel.url} controls muted className="h-48 rounded bg-black" />
                {reel.frames.map((f, i) => (
                  <button
                    key={f.url}
                    type="button"
                    onClick={() => setCover(i)}
                    className={`rounded p-0.5 text-center text-xs ${cover === i ? "bg-indigo-600 text-white" : "text-zinc-500 hover:bg-zinc-100"}`}
                    title="Use this frame as the cover"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.url} alt={`Frame at ${mmss(f.at)}`} className="h-40 rounded object-cover" />
                    {mmss(f.at)}
                  </button>
                ))}
                {customCover && (
                  <button
                    type="button"
                    onClick={() => setCover("custom")}
                    className={`rounded p-0.5 text-center text-xs ${cover === "custom" ? "bg-indigo-600 text-white" : "text-zinc-500 hover:bg-zinc-100"}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={customCover.url} alt="Uploaded cover" className="h-40 rounded object-cover" />
                    your image
                  </button>
                )}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-indigo-700 underline">
                Upload a cover image instead (JPEG)
                <input
                  type="file"
                  accept="image/jpeg"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (customCover) URL.revokeObjectURL(customCover.url);
                    setCustomCover({ file: f, url: URL.createObjectURL(f) });
                    setCover("custom");
                  }}
                />
              </label>
              <p className="help">The cover shows on your profile grid. Claude also looks at these frames to write the caption.</p>
            </>
          )}
        </div>
      )}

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
          placeholder="What's in the media, the angle/hook you want, anything to mention or avoid. For a reel, say what happens and what is said: Claude sees a few frames, not the video."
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
        <button className="btn-primary" disabled={!files.length || !!shapeError || reading || selected.size === 0 || !!busy}>
          {busy && <Spinner />}
          {busy ?? "Generate captions"}
        </button>
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </form>
  );
}
