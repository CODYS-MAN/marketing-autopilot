import {
  BRAND_KIT_BUCKET,
  type BeatPlan,
  type Brief,
  MOOD_LABELS,
  MUSIC_CHANGEABLE,
  type MusicTrack,
  pickTrack,
  type ReelFiles,
  type ReelMood,
  type Score,
  ScoreSchema,
  staysOf,
  tempoOptions,
  tempoOptionsFor,
  type Variant,
} from "@ma/core";
import type { StructuredStream } from "./claude";
import { composeScore, type Composition } from "./composer";
import { audit, type Db } from "./db";
import { must, PermanentJobError } from "./generation";
import { log } from "./log";
import type { ReelMaker, ReelMusic } from "./render/reel";
import { playScore } from "./render/synth";

export interface MusicDeps {
  db: Db;
  maker: ReelMaker;
  /** Lazy so a missing API key only fails the jobs that need Claude. */
  claude: () => StructuredStream;
  /** Writes the music. */
  composerModel: string;
}

/** What a new Reel sounds like, and how long its slides stay. */
export interface ReelSound {
  audio: ReelMusic | null;
  track: ReelFiles["track"];
  /** Adjusted to the beat when Claude composed the music. */
  stays: number[];
  /** Why there is no sound although the playbook asks for some. */
  note: string | null;
}

/**
 * The music for a new Reel, by the playbook's choice. A retry stays with the music of the videos it
 * already has. When composing fails, a track from the brand kit steps in: music never stops a Reel.
 */
export async function soundFor(deps: MusicDeps, brief: Brief, stays: number[]): Promise<ReelSound> {
  const { db } = deps;
  const pb = brief.playbook_id ? await must<{ reel_mood: ReelMood }[]>(db.from("playbooks").select("reel_mood").eq("id", brief.playbook_id), "load playbook mood") : [];
  // Carousels that were uploaded, or whose playbook is gone, take any track.
  const mood = pb[0]?.reel_mood ?? "any";
  if (mood === "none") return { audio: null, track: null, stays, note: null };
  const tracks = await must<MusicTrack[]>(db.from("music_tracks").select("*").eq("brand_id", brief.brand_id), "load music");
  const earlier = Object.values(brief.reel_media ?? {}).find((f) => f.track)?.track;
  let track = tracks.find((t) => t.id === earlier?.id) ?? null;
  if (!track && mood === "composed") {
    try {
      const { score, plan } = await composeFor(deps, brief, tempoOptions(stays), { again: true });
      return { audio: await perform(score, plan), track: { id: null, title: score.title }, stays: plan.stays, note: null };
    } catch (e) {
      log.warn("couldn't compose music; using a track from the brand kit", { brief: brief.id, error: (e as Error).message });
    }
  }
  track ??= pickTrack(tracks, mood);
  if (track) {
    const audio = await downloadTrack(db, track);
    await markTrackUsed(db, track);
    return { audio, track: { id: track.id, title: track.title }, stays, note: null };
  }
  const note =
    mood === "any" ? null : mood === "composed" ? `${NO_SOUND}: Claude couldn't compose music for it.` : `${NO_SOUND}: the brand kit has no music for the mood "${MOOD_LABELS[mood]}".`;
  return { audio: null, track: null, stays, note };
}

const perform = async (score: Score, plan: BeatPlan): Promise<ReelMusic> => ({ audio: await playScore(score, plan), start: 0, composed: true });

/** `again`: play the score the brief already has, if it fits. Otherwise it's the one to replace. */
async function composeFor(deps: MusicDeps, brief: Brief, plans: BeatPlan[], opts: { again: boolean }): Promise<Composition> {
  const { db } = deps;
  const saved = ScoreSchema.safeParse(brief.reel_score).data ?? null;
  if (opts.again && saved) {
    const plan = plans.find((p) => p.bpm === saved.bpm && p.beats.length === saved.sections.length);
    if (plan) return { score: saved, plan };
  }
  const recent = await must<{ reel_score: Score }[]>(
    db.from("briefs").select("reel_score").eq("brand_id", brief.brand_id).neq("id", brief.id).not("reel_score", "is", null).order("created_at", { ascending: false }).limit(5),
    "load earlier music",
  );
  const made = await composeScore(deps.claude(), deps.composerModel, {
    title: brief.title,
    slides: brief.slides,
    plans,
    recent: recent.map((r) => r.reel_score),
    replaces: opts.again ? null : saved,
  });
  // Saved right away: a retry must not pay for the music again.
  await must(db.from("briefs").update({ reel_score: made.score }).eq("id", brief.id).select("id").single(), "save music");
  brief.reel_score = made.score;
  log.info("music composed", { brief: brief.id, title: made.score.title, key: made.score.key, bpm: made.score.bpm });
  return made;
}

export async function downloadTrack(db: Db, track: MusicTrack): Promise<ReelMusic> {
  const { data, error } = await db.storage.from(BRAND_KIT_BUCKET).download(track.storage_path);
  if (error || !data) throw new Error(`download music "${track.title}": ${error?.message ?? "no data"}`);
  return { audio: Buffer.from(await data.arrayBuffer()), start: Number(track.start_at) };
}

/** Start of the note on a Reel that should have had music. */
export const NO_SOUND = "This Reel has no sound";

/** So the next Reel takes another track. */
export async function markTrackUsed(db: Db, track: MusicTrack, now = new Date()): Promise<void> {
  const { error } = await db.from("music_tracks").update({ last_used_at: now.toISOString() }).eq("id", track.id);
  if (error) log.warn("couldn't note that a track was used", { track: track.id, error: error.message });
}

/**
 * change_reel_music: another track, new music from Claude, or none under a brief's finished Reels. The picture is copied
 * as it is, so a track takes seconds and new music about a minute. New files are written, and the old ones go once no post uses them.
 */
export async function handleChangeReelMusic(deps: MusicDeps, payload: { brief_id: string; track_id: string | null; compose?: boolean }): Promise<void> {
  const { db, maker } = deps;
  const brief = await must<Brief>(db.from("briefs").select("*").eq("id", payload.brief_id).maybeSingle(), "load brief");
  if (!brief.reel_music_changing) return;
  if (brief.reel_status !== "ready" || brief.videos_deleted_at) throw new PermanentJobError("There is no finished Reel to change");

  let track: MusicTrack | null = null;
  if (payload.track_id) {
    const rows = await must<MusicTrack[]>(db.from("music_tracks").select("*").eq("id", payload.track_id).eq("brand_id", brief.brand_id), "load track");
    if (!rows[0]) throw new PermanentJobError("That track was removed from the brand kit");
    track = rows[0];
  }
  const picked: Pick<ReelSound, "audio" | "track"> = track ? { audio: await downloadTrack(db, track), track: { id: track.id, title: track.title } } : { audio: null, track: null };
  // Languages have the same page turns, so they share the music; only a different number of slides needs its own.
  const composed = new Map<string, Pick<ReelSound, "audio" | "track">>();
  const soundOf = async (stays: number[]) => {
    if (!payload.compose) return picked;
    const key = stays.join();
    let sound = composed.get(key);
    if (!sound) {
      const { score, plan } = await composeFor(deps, brief, tempoOptionsFor(stays), { again: false });
      composed.set(key, (sound = { audio: await perform(score, plan), track: { id: null, title: score.title } }));
    }
    return sound;
  };

  // Languages of an uploaded carousel share one video.
  const swapped = new Map<string, ReelFiles>();
  const files: Record<string, ReelFiles> = {};
  for (const [locale, old] of Object.entries(brief.reel_media)) {
    let next = swapped.get(old.video);
    if (!next) {
      const { data, error } = await db.storage.from("media").download(old.video);
      if (error || !data) throw new Error(`download ${old.video}: ${error?.message ?? "no data"}`);
      const stays = staysOf(old, brief.slides, brief.media.length);
      const sound = await soundOf(stays);
      const mp4 = await maker.changeMusic(Buffer.from(await data.arrayBuffer()), old.seconds, sound.audio);
      const video = `${brief.owner_id}/${brief.id}/reel/${locale}-${Date.now()}.mp4`;
      const { error: upErr } = await db.storage.from("media").upload(video, mp4, { contentType: "video/mp4", upsert: true });
      if (upErr) throw new Error(`upload ${video}: ${upErr.message}`);
      next = { ...old, video, track: sound.track, stays };
      swapped.set(old.video, next);
    }
    files[locale] = next;
  }

  for (const [old, next] of swapped) {
    const posts = await must<Pick<Variant, "id" | "warnings">[]>(
      db.from("variants").select("id, warnings").eq("brief_id", brief.id).eq("kind", "reel").contains("media", JSON.stringify([{ path: old }])),
      "load Reel posts",
    );
    for (const p of posts) {
      await must(
        db
          .from("variants")
          .update({ media: [{ path: next.video, mime: "video/mp4", kind: "video" }], warnings: p.warnings.filter((w) => !w.startsWith(NO_SOUND)) })
          .eq("id", p.id)
          // Checked here and not above: the post may be approved at any moment.
          .in("status", [...MUSIC_CHANGEABLE])
          // Instagram already has the old video of these, and a retry goes on with that upload.
          .is("remote_container_id", null)
          .select("id"),
        "put the new Reel into its post",
      );
    }
  }
  await must(db.from("briefs").update({ reel_media: files, reel_music_changing: false, reel_music_error: null }).eq("id", brief.id).select("id").single(), "save Reel");
  if (track) await markTrackUsed(db, track);
  await audit(db, { owner_id: brief.owner_id, action: "reel_music_changed", entity: "brief", entity_id: brief.id, data: { track: Object.values(files)[0]?.track?.title ?? null, composed: payload.compose ?? false } });

  // Everything is saved; a leftover file only costs space.
  const left = await must<Pick<Variant, "media">[]>(db.from("variants").select("media").eq("brief_id", brief.id), "load posts");
  const used = new Set(left.flatMap((v) => v.media.map((m) => m.path)));
  const unused = [...swapped.keys()].filter((p) => !used.has(p));
  if (unused.length) {
    const { error } = await db.storage.from("media").remove(unused);
    if (error) log.warn("couldn't delete replaced Reels", { brief: brief.id, error: error.message });
  }
}

/** Called when a change_reel_music job has exhausted its retries: the Reel keeps the sound it had. */
export async function markMusicChangeFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (type !== "change_reel_music" || typeof payload.brief_id !== "string") return;
  await db.from("briefs").update({ reel_music_changing: false, reel_music_error: message }).eq("id", payload.brief_id);
}
