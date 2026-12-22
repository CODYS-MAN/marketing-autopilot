import { describe, expect, it } from "vitest";
import { validateCaption } from "./caption";
import { mediaProxyUrl, signMediaToken, verifyMediaToken } from "./media-token";
import {
  classifyTikTokFailure,
  EMPTY_TIKTOK_OPTIONS,
  isInTikTokInbox,
  nextDraftCheck,
  parseTikTokOptions,
  TIKTOK_CHUNK_SIZE,
  tiktokChunkPlan,
  tiktokConsentText,
  tiktokOptionIssues,
  tiktokPermalink,
  tiktokPhotoText,
  tiktokPostKind,
  type TikTokPostOptions,
} from "./tiktok";

const info = {
  privacy_level_options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"] as const,
  comment_disabled: false,
  duet_disabled: true,
  stitch_disabled: false,
};
const ok: TikTokPostOptions = { ...EMPTY_TIKTOK_OPTIONS, privacy_level: "PUBLIC_TO_EVERYONE", consent: true };

describe("TikTok post settings (Content Sharing Guidelines)", () => {
  it("starts with nothing chosen and asks for privacy and consent", () => {
    expect(tiktokOptionIssues(EMPTY_TIKTOK_OPTIONS, { ...info, privacy_level_options: [...info.privacy_level_options] }, { kind: "photo", audited: true })).toEqual([
      "Choose who can see this TikTok post.",
      "Confirm the TikTok consent declaration.",
    ]);
  });
  it("accepts a complete choice", () => {
    expect(tiktokOptionIssues(ok, { ...info, privacy_level_options: [...info.privacy_level_options] }, { kind: "video", audited: true })).toEqual([]);
  });
  it("enforces the creator's options, disabled interactions, disclosure and the unaudited limit", () => {
    const opts = [...info.privacy_level_options];
    const i = (o: Partial<TikTokPostOptions>, ctx = { kind: "video" as const, audited: true }) => tiktokOptionIssues({ ...ok, ...o }, { ...info, privacy_level_options: opts }, ctx);
    expect(i({ privacy_level: "FOLLOWER_OF_CREATOR" })[0]).toMatch(/isn't available/);
    expect(i({ allow_duet: true })).toEqual(["Duets are turned off on this TikTok account."]);
    expect(i({ allow_duet: true }, { kind: "photo" as never, audited: true })).toEqual([]); // photos have no duet
    expect(i({ commercial: true })[0]).toMatch(/choose "Your brand", "Branded content", or both/);
    expect(i({ commercial: true, branded_content: true, privacy_level: "SELF_ONLY" })[0]).toMatch(/Branded content can't be private/);
    expect(i({}, { kind: "video", audited: false })[0]).toMatch(/can only be "Only me"/);
    expect(i({ privacy_level: "SELF_ONLY" }, { kind: "video", audited: false })).toEqual([]);
  });
  it("shows the right consent line", () => {
    expect(tiktokConsentText({ commercial: false, branded_content: false }).text).toBe("By posting, you agree to TikTok's Music Usage Confirmation.");
    expect(tiktokConsentText({ commercial: true, branded_content: true })).toEqual({
      text: "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.",
      brandedPolicy: true,
    });
  });
  it("reads stored settings defensively", () => {
    expect(parseTikTokOptions({})).toEqual(EMPTY_TIKTOK_OPTIONS);
    expect(parseTikTokOptions({ privacy_level: "NOPE" })).toEqual(EMPTY_TIKTOK_OPTIONS);
    expect(parseTikTokOptions({ privacy_level: "SELF_ONLY", consent: true })).toMatchObject({ privacy_level: "SELF_ONLY", consent: true });
  });
});

describe("TikTok text and media", () => {
  it("splits photo captions into title and description", () => {
    expect(tiktokPhotoText("Earn your scroll\nCards first.\nApps after.", ["studytok", "#flashcards"])).toEqual({
      title: "Earn your scroll",
      description: "Cards first.\nApps after.\n\n#studytok #flashcards",
    });
    const long = "word ".repeat(30).trim();
    const t = tiktokPhotoText(long, []);
    expect(t.title.length).toBeLessThanOrEqual(90);
    expect(t.title.endsWith("…")).toBe(true);
    expect(t.description).toBe(long);
  });
  it("checks TikTok caption limits", () => {
    const issues = validateCaption({ caption: `${"x".repeat(95)}\nrest`, hashtags: [] }, { platform: "tiktok", tiktokPhoto: true, bannedClaims: [], glossary: [] });
    expect(issues.map((i) => i.code)).toEqual(["title_too_long"]);
    expect(validateCaption({ caption: "x".repeat(2300), hashtags: [] }, { platform: "tiktok", bannedClaims: [], glossary: [] })[0]?.message).toMatch(/TikTok allows 2200/);
  });
  it("maps variant kinds and builds permalinks", () => {
    expect(tiktokPostKind("carousel")).toBe("photo");
    expect(tiktokPostKind("image")).toBe("photo");
    expect(tiktokPostKind("reel")).toBe("video");
    expect(tiktokPermalink("@fb", "photo", "7312345678901234567")).toBe("https://www.tiktok.com/@fb/photo/7312345678901234567");
  });
  it("plans video chunks: one request up to 64 MB, else 10 MB chunks with the remainder in the last", () => {
    expect(tiktokChunkPlan(5_000_000)).toEqual({ chunkSize: 5_000_000, totalChunks: 1, ranges: [{ first: 0, last: 4_999_999 }] });
    const size = 3 * TIKTOK_CHUNK_SIZE + 123 + 64 * 1024 * 1024; // > 64 MB
    const p = tiktokChunkPlan(size);
    expect(p.chunkSize).toBe(TIKTOK_CHUNK_SIZE);
    expect(p.totalChunks).toBe(Math.floor(size / TIKTOK_CHUNK_SIZE));
    expect(p.ranges[0]).toEqual({ first: 0, last: TIKTOK_CHUNK_SIZE - 1 });
    expect(p.ranges.at(-1)!.last).toBe(size - 1);
    expect(p.ranges.at(-1)!.last - p.ranges.at(-1)!.first + 1).toBeGreaterThanOrEqual(TIKTOK_CHUNK_SIZE);
  });
  it("classifies failures", () => {
    expect(classifyTikTokFailure("auth_removed").kind).toBe("auth");
    expect(classifyTikTokFailure("spam_risk_too_many_posts").kind).toBe("daily_cap");
    expect(classifyTikTokFailure("spam_risk_text").kind).toBe("spam");
    expect(classifyTikTokFailure("photo_pull_failed").kind).toBe("retry");
    expect(classifyTikTokFailure("frame_rate_check_failed").kind).toBe("media");
    expect(classifyTikTokFailure("unaudited_client_can_only_post_to_private_accounts").message).toMatch(/private/);
  });
});

describe("signed media links", () => {
  const secret = "s3cret";
  const at = new Date("2026-12-16T10:00:00Z");
  it("round-trips, and refuses tampered, expired or traversing tokens", () => {
    const t = signMediaToken("u1/brief/01.jpg", new Date(at.getTime() + 3_600_000), secret);
    expect(verifyMediaToken(t, secret, at)).toBe("u1/brief/01.jpg");
    expect(verifyMediaToken(t, "other", at)).toBeNull();
    expect(verifyMediaToken(`${t}x`, secret, at)).toBeNull();
    expect(verifyMediaToken(t, secret, new Date(at.getTime() + 2 * 3_600_000))).toBeNull();
    const [, sig] = t.split(".");
    const forged = `${Buffer.from(JSON.stringify({ p: "other/x.jpg", e: 9_999_999_999 })).toString("base64url")}.${sig}`;
    expect(verifyMediaToken(forged, secret, at)).toBeNull();
    expect(verifyMediaToken(signMediaToken("../etc/passwd", new Date(at.getTime() + 60_000), secret), secret, at)).toBeNull();
    expect(verifyMediaToken("garbage", secret, at)).toBeNull();
    expect(verifyMediaToken(t, "", at)).toBeNull();
  });
  it("builds the URL on the verified prefix", () => {
    expect(mediaProxyUrl("https://app.example.com/m/", "u1/b/01.jpg", new Date(at.getTime() + 60_000), secret)).toMatch(/^https:\/\/app\.example\.com\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.jpg$/);
  });
});

describe("TikTok drafts", () => {
  it("need no settings, and older posts stay direct", () => {
    expect(tiktokOptionIssues({ ...EMPTY_TIKTOK_OPTIONS, mode: "draft" }, null, { kind: "video", audited: false })).toEqual([]);
    expect(parseTikTokOptions({ privacy_level: "SELF_ONLY", consent: true }).mode).toBe("direct");
  });
  it("are in the inbox only between sending and the result", () => {
    expect(isInTikTokInbox({ status: "publishing", draft_sent_at: "2026-12-22T10:00:00Z" })).toBe(true);
    expect(isInTikTokInbox({ status: "publishing", draft_sent_at: null })).toBe(false);
    expect(isInTikTokInbox({ status: "published", draft_sent_at: "2026-12-22T10:00:00Z" })).toBe(false);
  });
  it("are checked less and less often, for 7 days", () => {
    const sent = new Date("2026-12-22T10:00:00Z");
    const waitAfter = (min: number) => {
      const now = new Date(sent.getTime() + min * 60_000);
      const next = nextDraftCheck(sent, now);
      return next && (next.getTime() - now.getTime()) / 60_000;
    };
    expect([0, 90, 2 * 1440, 8 * 1440].map(waitAfter)).toEqual([5, 30, 360, null]);
  });
});
