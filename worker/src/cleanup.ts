import { type Brief, type MediaItem, type Variant, VIDEO_KEEP_DAYS, videosDeletedOn } from "@ma/core";
import { audit, type Db } from "./db";
import { log } from "./log";

type Post = Pick<Variant, "status" | "published_at" | "media">;
type BriefFiles = Pick<Brief, "id" | "owner_id" | "media" | "frames" | "cover_path" | "reel_media" | "reel_status"> & { variants: Post[] };

const isVideo = (m: MediaItem) => m.kind === "video";

/**
 * The files to delete for a brief: its videos and the frames Claude looked at. Empty until two
 * weeks after the last post with a video went out (see videosDeletedOn). Covers and slides stay.
 */
export function filesToDelete(b: BriefFiles, now: Date): string[] {
  const posts = b.variants.filter((v) => v.media.some(isVideo));
  const due = videosDeletedOn(posts);
  if (b.reel_status === "making" || !due || due > now) return [];
  const paths = [
    ...[...b.media, ...posts.flatMap((v) => v.media)].filter(isVideo).map((m) => m.path),
    ...Object.values(b.reel_media ?? {}).map((r) => r.video),
    ...(b.frames ?? []).map((f) => f.path),
  ];
  return [...new Set(paths)].filter((p) => p !== b.cover_path);
}

/** Deletes the videos of posts that went out two weeks ago. Runs every few hours, so a missed file is picked up next time. */
export async function deletePublishedVideos(db: Db, now = new Date()): Promise<{ briefs: number; files: number }> {
  const { data, error } = await db
    .from("variants")
    .select("brief_id, briefs!inner(videos_deleted_at)")
    .eq("status", "published")
    .lte("published_at", new Date(now.getTime() - VIDEO_KEEP_DAYS * 86_400_000).toISOString())
    .contains("media", JSON.stringify([{ kind: "video" }]))
    .is("briefs.videos_deleted_at", null)
    .limit(500);
  if (error) throw new Error(`find published videos: ${error.message}`);
  const ids = [...new Set((data as unknown as { brief_id: string }[]).map((v) => v.brief_id))];
  const total = { briefs: 0, files: 0 };
  for (const id of ids) {
    const { data: b, error: loadErr } = await db
      .from("briefs")
      .select("id, owner_id, media, frames, cover_path, reel_media, reel_status, variants(status, published_at, media)")
      .eq("id", id)
      .maybeSingle<BriefFiles>();
    if (loadErr) throw new Error(`load brief: ${loadErr.message}`);
    const files = b ? filesToDelete(b, now) : [];
    if (!b || files.length === 0) continue;
    // Mark first: from here on a rejected post can't be revived without its video.
    const mark = async (at: string | null) => {
      const { error: e } = await db.from("briefs").update({ videos_deleted_at: at }).eq("id", b.id);
      if (e) throw new Error(`mark videos deleted: ${e.message}`);
    };
    await mark(now.toISOString());
    const { error: rmErr } = await db.storage.from("media").remove(files);
    if (rmErr) {
      await mark(null);
      log.warn("couldn't delete published videos; trying again later", { brief: b.id, error: rmErr.message });
      continue;
    }
    await audit(db, { owner_id: b.owner_id, action: "published_videos_deleted", entity: "brief", entity_id: b.id, data: { files: files.length } });
    total.briefs++;
    total.files += files.length;
  }
  return total;
}
