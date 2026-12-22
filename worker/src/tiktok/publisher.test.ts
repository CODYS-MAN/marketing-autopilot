import { EMPTY_TIKTOK_OPTIONS, type MediaItem, type TikTokCreatorInfo } from "@ma/core";
import { describe, expect, it } from "vitest";
import { parseTikTokJson, type TikTokApi, TikTokApiError, type TikTokStatus } from "./api";
import { publishToTikTok, type TikTokPublishDeps, type TikTokPublishInput } from "./publisher";

const info: TikTokCreatorInfo = {
  creator_username: "flashblock",
  creator_nickname: "Flashblock",
  privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  comment_disabled: false,
  duet_disabled: false,
  stitch_disabled: false,
  max_video_post_duration_sec: 600,
};

function fake(statuses: TikTokStatus[]) {
  const calls: string[] = [];
  const chunks: string[] = [];
  let photoBody: unknown;
  let videoInit: unknown;
  const api: TikTokApi = {
    creatorInfo: async () => (calls.push("creator"), info),
    initPhoto: async (_t, post, photos) => {
      calls.push("initPhoto");
      photoBody = { post, photos };
      return { publish_id: "p_photo" };
    },
    initVideo: async (_t, post, upload) => {
      calls.push("initVideo");
      videoInit = { post, upload };
      return { publish_id: "p_video", upload_url: "https://upload.example/x" };
    },
    initPhotoDraft: async (_t, text, photos) => {
      calls.push("initPhotoDraft");
      photoBody = { text, photos };
      return { publish_id: "d_photo" };
    },
    initVideoDraft: async (_t, upload) => {
      calls.push("initVideoDraft");
      videoInit = { upload };
      return { publish_id: "d_video", upload_url: "https://upload.example/d" };
    },
    uploadChunk: async (_u, bytes, r) => {
      chunks.push(`${r.first}-${r.last}/${r.total}:${bytes.byteLength}`);
    },
    status: async () => {
      calls.push("status");
      return statuses.shift() ?? { status: "PROCESSING_DOWNLOAD", post_ids: [] };
    },
    refresh: async () => {
      throw new Error("unused");
    },
    queryVideos: async () => [],
    followerCount: async () => null,
  };
  const saved: (string | null)[] = [];
  const deps: TikTokPublishDeps = {
    api,
    photoUrl: (p) => `https://app.example/m/${p}`,
    download: async () => ({ bytes: new Uint8Array(1000), mime: "video/mp4" }),
    savePublishId: async (_v, id) => void saved.push(id),
    sleep: async () => {},
    maxPolls: 3,
  };
  return { deps, calls, chunks, saved, get photoBody() { return photoBody; }, get videoInit() { return videoInit; } };
}

const photos: MediaItem[] = [
  { path: "u/b/01.jpg", mime: "image/jpeg", kind: "image" },
  { path: "u/b/02.jpg", mime: "image/jpeg", kind: "image" },
];
const input = (o: Partial<TikTokPublishInput> = {}): TikTokPublishInput => ({
  variantId: "v1",
  kind: "carousel",
  caption: "Earn your scroll\nCards first.",
  hashtags: ["studytok"],
  media: photos,
  handle: "flashblock",
  token: "tok",
  options: { ...EMPTY_TIKTOK_OPTIONS, privacy_level: "PUBLIC_TO_EVERYONE", allow_comment: true, consent: true },
  publishId: null,
  audited: true,
  ...o,
});

describe("publishToTikTok", () => {
  it("posts a carousel as a photo post pulled from the verified prefix, then waits for completion", async () => {
    const f = fake([{ status: "PROCESSING_DOWNLOAD", post_ids: [] }, { status: "PUBLISH_COMPLETE", post_ids: ["7312345678901234567"] }]);
    const out = await publishToTikTok(input(), f.deps);
    expect(out).toEqual({ type: "published", mediaId: "7312345678901234567", permalink: "https://www.tiktok.com/@flashblock/photo/7312345678901234567" });
    expect(f.calls).toEqual(["creator", "initPhoto", "status", "status"]);
    expect(f.saved).toEqual(["p_photo"]);
    expect(f.photoBody).toEqual({
      post: {
        privacy_level: "PUBLIC_TO_EVERYONE",
        disable_comment: false,
        brand_content_toggle: false,
        brand_organic_toggle: false,
        is_aigc: false,
        title: "Earn your scroll",
        description: "Cards first.\n\n#studytok",
        auto_add_music: true,
      },
      photos: { urls: ["https://app.example/m/u/b/01.jpg", "https://app.example/m/u/b/02.jpg"], coverIndex: 0 },
    });
  });

  it("uploads a video in one chunk and saves the publish id only after the upload", async () => {
    const f = fake([{ status: "PUBLISH_COMPLETE", post_ids: ["1"] }]);
    const out = await publishToTikTok(input({ kind: "reel", media: [{ path: "u/v.mp4", mime: "video/mp4", kind: "video" }] }), f.deps);
    expect(out).toMatchObject({ type: "published", permalink: "https://www.tiktok.com/@flashblock/video/1" });
    expect(f.chunks).toEqual(["0-999/1000:1000"]);
    expect(f.videoInit).toMatchObject({ upload: { video_size: 1000, chunk_size: 1000, total_chunk_count: 1 }, post: { disable_duet: true, disable_stitch: true } });
    expect(f.saved).toEqual(["p_video"]);
  });

  it("only polls when an earlier attempt already started the post (never posts twice)", async () => {
    const f = fake([{ status: "PUBLISH_COMPLETE", post_ids: ["9"] }]);
    await publishToTikTok(input({ publishId: "p_old" }), f.deps);
    expect(f.calls).toEqual(["status"]);
  });

  it("refuses settings the creator can't use, before calling TikTok's post endpoints", async () => {
    const f = fake([]);
    const out = await publishToTikTok(input({ options: { ...EMPTY_TIKTOK_OPTIONS, privacy_level: "FOLLOWER_OF_CREATOR", consent: true } }), f.deps);
    expect(out).toMatchObject({ type: "failed" });
    expect(f.calls).toEqual(["creator"]);
  });

  it("maps failures: daily cap waits a day, auth asks to reconnect, pull failures start over", async () => {
    let f = fake([{ status: "FAILED", fail_reason: "spam_risk_too_many_posts", post_ids: [] }]);
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "retry", delayMs: 86_400_000 });
    expect(f.saved).toEqual(["p_photo", null]);
    f = fake([{ status: "FAILED", fail_reason: "auth_removed", post_ids: [] }]);
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "failed", needsReauth: true });
    f = fake([{ status: "FAILED", fail_reason: "photo_pull_failed", post_ids: [] }]);
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "retry" });
  });

  it("keeps waiting (retry later, publish id kept) while TikTok is still processing", async () => {
    const f = fake([]);
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "retry", reason: "TikTok is still processing the post" });
    expect(f.saved).toEqual(["p_photo"]);
  });

  it("treats API errors by kind", async () => {
    const f = fake([]);
    f.deps.api.initPhoto = async () => {
      throw new TikTokApiError("rate", "rate_limit_exceeded", 429);
    };
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "retry", delayMs: 60_000 });
    f.deps.api.initPhoto = async () => {
      throw new TikTokApiError("bad token", "access_token_invalid", 401);
    };
    expect(await publishToTikTok(input(), f.deps)).toMatchObject({ type: "failed", needsReauth: true });
  });
});

describe("publishToTikTok: send as draft", () => {
  const draft = { ...EMPTY_TIKTOK_OPTIONS, mode: "draft" as const };

  it("sends a carousel to the inbox with its text, without settings or a creator check", async () => {
    const f = fake([{ status: "PROCESSING_DOWNLOAD", post_ids: [] }, { status: "SEND_TO_USER_INBOX", post_ids: [] }]);
    expect(await publishToTikTok(input({ options: draft, audited: false }), f.deps)).toEqual({ type: "inbox" });
    expect(f.calls).toEqual(["initPhotoDraft", "status", "status"]);
    expect(f.saved).toEqual(["d_photo"]);
    expect(f.photoBody).toEqual({
      text: { title: "Earn your scroll", description: "Cards first.\n\n#studytok" },
      photos: { urls: ["https://app.example/m/u/b/01.jpg", "https://app.example/m/u/b/02.jpg"], coverIndex: 0 },
    });
  });

  it("uploads a video draft", async () => {
    const f = fake([{ status: "SEND_TO_USER_INBOX", post_ids: [] }]);
    const out = await publishToTikTok(input({ options: draft, kind: "reel", media: [{ path: "u/v.mp4", mime: "video/mp4", kind: "video" }] }), f.deps);
    expect(out).toEqual({ type: "inbox" });
    expect(f.calls).toEqual(["initVideoDraft", "status"]);
    expect(f.chunks).toEqual(["0-999/1000:1000"]);
  });

  it("never sends a second draft on a retry", async () => {
    const f = fake([{ status: "SEND_TO_USER_INBOX", post_ids: [] }]);
    expect(await publishToTikTok(input({ options: draft, publishId: "d_old" }), f.deps)).toEqual({ type: "inbox" });
    expect(f.calls).toEqual(["status"]);
  });

  it("asks to reconnect when drafts weren't allowed, without marking the account signed out", async () => {
    const f = fake([]);
    f.deps.api.initPhotoDraft = async () => {
      throw new TikTokApiError("scope", "scope_not_authorized", 401);
    };
    const out = await publishToTikTok(input({ options: draft }), f.deps);
    expect(out).toMatchObject({ type: "failed", reason: expect.stringMatching(/Reconnect/) });
    expect(out).not.toHaveProperty("needsReauth");
  });

  it("waits a day when the inbox is full", async () => {
    const f = fake([]);
    f.deps.api.initPhotoDraft = async () => {
      throw new TikTokApiError("too many", "spam_risk_too_many_pending_share", 403);
    };
    expect(await publishToTikTok(input({ options: draft }), f.deps)).toMatchObject({ type: "retry", delayMs: 86_400_000, reason: expect.stringMatching(/inbox/) });
  });
});

describe("parseTikTokJson", () => {
  it("keeps 64-bit post ids exact", () => {
    const j = parseTikTokJson('{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7312345678901234567]},"error":{"code":"ok"}}');
    expect((j.data as { publicaly_available_post_id: string[] }).publicaly_available_post_id).toEqual(["7312345678901234567"]);
  });
});
