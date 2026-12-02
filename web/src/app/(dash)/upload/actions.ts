"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireBrand } from "@/lib/auth";

const Media = z.object({
  path: z.string().min(1),
  mime: z.enum(["image/jpeg", "video/mp4", "video/quicktime"]),
  kind: z.enum(["image", "video"]),
});

const CreateBrief = z.object({
  briefId: z.string().uuid(),
  title: z.string().trim().max(200),
  notes: z.string().trim().max(5000),
  media: z.array(Media).min(1).max(10),
  /** Reels: JPEG frames taken from the video in the browser, and the cover (a frame or an uploaded JPEG). */
  frames: z.array(Media.extend({ mime: z.literal("image/jpeg"), kind: z.literal("image") })).max(6).default([]),
  coverPath: z.string().min(1).nullable().default(null),
  accountIds: z.array(z.string().uuid()).min(1, "Pick at least one account"),
});

export async function createBrief(input: z.input<typeof CreateBrief>): Promise<{ error: string } | void> {
  const { supabase, user, brand } = await requireBrand();
  const parsed = CreateBrief.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; ") };
  const v = parsed.data;

  // Media must live in this user's folder for this brief.
  const prefix = `${user.id}/${v.briefId}/`;
  if (!v.media.every((m) => m.path.startsWith(prefix))) return { error: "Invalid media path" };
  const videos = v.media.filter((m) => m.kind === "video").length;
  const media_kind = v.media.length > 1 ? "carousel" : videos ? "video" : "image";
  // Frames and a cover only make sense for a reel.
  const frames = media_kind === "video" ? v.frames : [];
  const cover_path = media_kind === "video" ? v.coverPath : null;
  if (!frames.every((m) => m.path.startsWith(prefix)) || (cover_path && !cover_path.startsWith(prefix)) || cover_path?.match(/\.(mp4|mov)$/i))
    return { error: "Invalid frame or cover path" };

  const { data: accounts } = await supabase.from("accounts").select("id").in("id", v.accountIds);
  if ((accounts ?? []).length !== v.accountIds.length) return { error: "Unknown account selected" };

  const { error } = await supabase.from("briefs").insert({
    id: v.briefId,
    owner_id: user.id,
    brand_id: brand.id,
    mode: "upload",
    title: v.title,
    notes: v.notes,
    media: v.media,
    media_kind,
    frames,
    cover_path,
    target_account_ids: v.accountIds,
    status: "generating",
  });
  if (error) return { error: error.message };
  const { error: jobErr } = await supabase
    .from("jobs")
    .insert({ owner_id: user.id, type: "generate_captions", payload: { brief_id: v.briefId }, max_attempts: 3 });
  if (jobErr) return { error: jobErr.message };
  await supabase.from("audit_log").insert({ action: "brief_created", entity: "brief", entity_id: v.briefId, data: { media_kind } });
  redirect(`/review/${v.briefId}`);
}
