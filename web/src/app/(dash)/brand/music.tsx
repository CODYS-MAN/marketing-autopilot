"use client";
import { BRAND_KIT_BUCKET, BRAND_KIT_MAX_BYTES, MOOD_LABELS, MUSIC_MOODS, MUSIC_TYPES, type MusicTrack } from "@ma/core";
import { useActionState, useState } from "react";
import { FilePicker } from "@/components/file-picker";
import { keepValues } from "@/components/keep-values";
import { SubmitButton } from "@/components/submit-button";
import { createClient } from "@/lib/supabase/browser";
import type { FormState } from "./actions";
import { addTrack, deleteTrack, saveTrack } from "./music-actions";

export type PlayableTrack = MusicTrack & { url: string | null };

const MAX_MB = BRAND_KIT_MAX_BYTES / 1024 / 1024;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Length of an audio file; also shows that it can be played at all. */
function audioSeconds(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (then: () => void) => {
      URL.revokeObjectURL(url);
      then();
    };
    audio.preload = "metadata";
    audio.onloadedmetadata = () => finish(() => (Number.isFinite(audio.duration) && audio.duration > 0 ? resolve(audio.duration) : reject(new Error(`Couldn't read the length of ${file.name}`))));
    audio.onerror = () => finish(() => reject(new Error(`${file.name} isn't a playable audio file`)));
    audio.src = url;
  });
}

function Details({ track }: { track?: MusicTrack }) {
  return (
    <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
      <div>
        <label className="label">Name</label>
        <input className="input" name="title" required maxLength={120} defaultValue={track?.title} />
      </div>
      <div>
        <label className="label">Mood</label>
        <select className="input" name="mood" defaultValue={track?.mood ?? "calm"}>
          {MUSIC_MOODS.map((m) => (
            <option key={m} value={m}>
              {MOOD_LABELS[m]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label">Start at (seconds)</label>
        <input className="input" name="start_at" type="number" min={0} step="0.1" required defaultValue={track?.start_at ?? 0} />
      </div>
      <div className="sm:col-span-3">
        <label className="label">Where the track and its license come from</label>
        <input className="input" name="license" required maxLength={500} placeholder="e.g. site, license number, link to the license" defaultValue={track?.license} />
      </div>
    </div>
  );
}

function AddTrack({ brandId, onAdded }: { brandId: string; onAdded: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [r, action] = useActionState<FormState, FormData>(async (_prev, data) => {
    const file = files[0];
    if (!file) return { error: "Choose an audio file first" };
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      const type = MUSIC_TYPES[ext];
      if (!type) return { error: "Use an MP3, M4A or WAV file" };
      if (file.size > BRAND_KIT_MAX_BYTES) return { error: `${file.name} is over ${MAX_MB} MB. An MP3 of the track will be much smaller.` };
      const seconds = await audioSeconds(file);
      const path = `${brandId}/${crypto.randomUUID()}.${ext}`;
      const storage = createClient().storage.from(BRAND_KIT_BUCKET);
      // A File keeps its own type in the upload, whatever contentType says.
      const { error } = await storage.upload(path, new Blob([file], { type }), { contentType: type });
      if (error) return { error: `Upload failed: ${error.message}` };
      const saved = await addTrack({
        title: String(data.get("title")),
        mood: data.get("mood") as MusicTrack["mood"],
        start_at: String(data.get("start_at")),
        license: String(data.get("license")),
        storage_path: path,
        seconds,
      });
      if (saved.error) await storage.remove([path]);
      else onAdded();
      return saved;
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, {});
  return (
    <form ref={keepValues} action={action} className="space-y-3">
      <FilePicker files={files} onPick={(f) => setFiles(f.slice(0, 1))} accept=".mp3,.m4a,.wav" label="Choose a track" hint={`MP3, M4A or WAV, up to ${MAX_MB} MB`} />
      <Details />
      <div className="flex items-center gap-3">
        <SubmitButton className="btn-primary" pendingText="Uploading…">
          Add track
        </SubmitButton>
        {r.error && <p className="text-sm text-red-600">{r.error}</p>}
      </div>
    </form>
  );
}

function TrackRow({ track }: { track: PlayableTrack }) {
  const [saved, save] = useActionState<FormState, FormData>(saveTrack, {});
  const [removed, remove] = useActionState<FormState, FormData>(deleteTrack, {});
  const error = saved.error ?? removed.error;
  return (
    <li className="space-y-2 border-t border-zinc-100 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-48 flex-1">
          <p className="font-medium">{track.title}</p>
          <p className="text-xs text-zinc-500">
            {MOOD_LABELS[track.mood]} · {mmss(track.seconds)}
            {Number(track.start_at) > 0 && ` · starts at ${mmss(Number(track.start_at))}`} · {track.last_used_at ? `last used ${track.last_used_at.slice(0, 10)}` : "not used yet"}
          </p>
        </div>
        {track.url && <audio src={track.url} controls preload="none" className="h-9 max-w-full" />}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-zinc-500">Edit</summary>
        <form ref={keepValues} className="mt-3 space-y-3">
          <input type="hidden" name="id" value={track.id} />
          <Details track={track} />
          <div className="flex items-center gap-3">
            <SubmitButton formAction={save} pendingText="Saving…">
              Save
            </SubmitButton>
            <SubmitButton
              formAction={remove}
              formNoValidate
              pendingText="Removing…"
              className="inline-flex items-center gap-1 text-sm text-red-600 hover:underline"
              onClick={(e) => {
                if (!confirm(`Remove "${track.title}"? Reels that already have it keep it.`)) e.preventDefault();
              }}
            >
              Remove
            </SubmitButton>
            {error ? <p className="text-red-600">{error}</p> : saved.ok && <p className="text-emerald-700">Saved</p>}
          </div>
        </form>
      </details>
    </li>
  );
}

export function MusicKit({ brandId, tracks }: { brandId: string; tracks: PlayableTrack[] }) {
  // A new key gives an empty form for the next track.
  const [added, setAdded] = useState(0);
  return (
    <div className="max-w-3xl space-y-6">
      <section className="card">
        <h2 className="mb-1 font-semibold">Music for Reels</h2>
        <p className="mb-3 text-sm text-zinc-500">
          Every Reel made from a carousel gets one of these tracks as its sound. They take turns, so posts in a row don&rsquo;t sound the same: 8–10 tracks are a
          good start. Each playbook can keep to one mood, and you can change the track of a Reel when you review it.
        </p>
        {tracks.length === 0 ? (
          <p className="text-sm text-zinc-400">No tracks yet, so Reels have no sound.</p>
        ) : (
          <ul>
            {tracks.map((t) => (
              <TrackRow key={t.id} track={t} />
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <h2 className="mb-1 font-semibold">Add a track</h2>
        <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">
          Only add music with a license for commercial use on social media. Songs from Instagram&rsquo;s or TikTok&rsquo;s own libraries aren&rsquo;t allowed here. Keep the
          license in case a Reel is ever flagged.
        </p>
        <AddTrack key={added} brandId={brandId} onAdded={() => setAdded((n) => n + 1)} />
        {added > 0 && <p className="mt-2 text-sm text-emerald-700">Added. It&rsquo;s in the list above.</p>}
      </section>
    </div>
  );
}
