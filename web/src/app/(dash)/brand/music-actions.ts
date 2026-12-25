"use server";
import { BRAND_KIT_BUCKET, MusicDetailsSchema, type MusicTrack } from "@ma/core";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";
import type { FormState } from "./actions";

const messageOf = (e: unknown) => (e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message);

const NewTrack = MusicDetailsSchema.extend({ storage_path: z.string().max(300), seconds: z.number().positive().max(36_000) });

const checkStart = (start: number, seconds: number) => {
  if (start >= seconds) throw new Error(`The track is only ${Math.floor(seconds)} seconds long; start earlier`);
};

/** The browser uploads the file to Storage first and passes its path. */
export async function addTrack(input: z.input<typeof NewTrack>): Promise<FormState> {
  try {
    const { supabase, brand } = await requireBrand();
    const v = NewTrack.parse(input);
    if (!v.storage_path.startsWith(`${brand.id}/`)) throw new Error("That file belongs to another workspace.");
    checkStart(v.start_at, v.seconds);
    const { data, error } = await supabase.from("music_tracks").insert({ brand_id: brand.id, ...v }).select("id").single();
    if (error) throw new Error(error.message);
    await supabase.from("audit_log").insert({ action: "music_added", entity: "music_track", entity_id: data.id, data: { title: v.title } });
    refresh();
    return { ok: true };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

export async function saveTrack(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const { supabase, brand } = await requireBrand();
    const id = z.string().uuid().parse(form.get("id"));
    const v = MusicDetailsSchema.parse(Object.fromEntries(form));
    const { data: track } = await supabase.from("music_tracks").select("seconds").eq("id", id).eq("brand_id", brand.id).maybeSingle<Pick<MusicTrack, "seconds">>();
    if (!track) throw new Error("Track not found");
    checkStart(v.start_at, Number(track.seconds));
    const { error } = await supabase.from("music_tracks").update(v).eq("id", id).eq("brand_id", brand.id);
    if (error) throw new Error(error.message);
    refresh();
    return { ok: true };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

/** Reels that already have the track keep it: the music is part of the video. */
export async function deleteTrack(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const { supabase, brand } = await requireBrand();
    const id = z.string().uuid().parse(form.get("id"));
    const { data, error } = await supabase.from("music_tracks").delete().eq("id", id).eq("brand_id", brand.id).select("storage_path");
    if (error) throw new Error(error.message);
    if (data[0]) await supabase.storage.from(BRAND_KIT_BUCKET).remove([data[0].storage_path]);
    refresh();
    return { ok: true };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
