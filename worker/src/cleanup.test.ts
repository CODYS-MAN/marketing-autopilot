import type { VariantStatus } from "@ma/core";
import { describe, expect, it } from "vitest";
import { filesToDelete } from "./cleanup";

const video = { path: "u/b/01.mp4", mime: "video/mp4", kind: "video" as const };
const image = (path: string) => ({ path, mime: "image/jpeg", kind: "image" as const });
const upload = (...statuses: VariantStatus[]) => ({
  id: "b", owner_id: "u", media: [video], frames: [image("u/b/frame-1.jpg"), image("u/b/frame-2.jpg")], cover_path: "u/b/frame-1.jpg",
  reel_media: {}, reel_status: null, variants: statuses.map((status) => ({ status, media: [video] })),
});

describe("filesToDelete", () => {
  it("deletes the video and frames but keeps the cover once every post is out", () => {
    expect(filesToDelete(upload("published", "published"))).toEqual(["u/b/01.mp4", "u/b/frame-2.jpg"]);
    expect(filesToDelete(upload("published", "rejected"))).toHaveLength(2);
  });
  it("keeps everything while any account may still need the video", () => {
    for (const s of ["draft", "pending_review", "approved", "scheduled", "publishing", "failed"] as const) {
      expect(filesToDelete(upload("published", s))).toEqual([]);
    }
  });
  it("keeps videos that were never published", () => {
    expect(filesToDelete(upload("rejected"))).toEqual([]);
    expect(filesToDelete(upload())).toEqual([]);
  });
  it("deletes a carousel's Reel but not its slides, even while the carousel waits", () => {
    const reel = { path: "u/b/reel/en.mp4", mime: "video/mp4", kind: "video" as const };
    const b = {
      ...upload(), media: [image("u/b/s1.jpg")], frames: [], cover_path: null, reel_status: "ready" as const,
      reel_media: { "en-US": { video: reel.path, cover: "u/b/reel/en.jpg", seconds: 20 } },
      variants: [{ status: "pending_review" as const, media: [image("u/b/s1.jpg")] }, { status: "published" as const, media: [reel] }],
    };
    expect(filesToDelete(b)).toEqual([reel.path]);
    expect(filesToDelete({ ...b, reel_status: "making" })).toEqual([]);
  });
});
