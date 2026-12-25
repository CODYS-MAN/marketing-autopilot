import { describe, expect, it } from "vitest";
import { MusicDetailsSchema, type MusicMood, pickTrack } from "./music";

const track = (id: string, mood: MusicMood, last_used_at: string | null, created_at = "2026-12-01T00:00:00Z") => ({ id, mood, last_used_at, created_at });

describe("pickTrack", () => {
  const tracks = [
    track("a", "calm", "2026-12-20T10:00:00Z"),
    track("b", "calm", "2026-12-19T10:00:00+00:00"),
    track("c", "upbeat", "2026-12-01T10:00:00Z"),
  ];

  it("takes the one used longest ago, within the mood", () => {
    expect(pickTrack(tracks, "any")?.id).toBe("c");
    expect(pickTrack(tracks, "calm")?.id).toBe("b");
  });

  it("starts with tracks that were never used, oldest upload first", () => {
    const fresh = [track("e", "calm", null, "2026-12-03T00:00:00Z"), track("d", "calm", null, "2026-12-02T00:00:00Z")];
    expect(pickTrack([...tracks, ...fresh], "any")?.id).toBe("d");
  });

  it("gives none when none fits or none is wanted", () => {
    expect(pickTrack(tracks, "focus")).toBeNull();
    expect(pickTrack(tracks, "none")).toBeNull();
    expect(pickTrack([], "any")).toBeNull();
  });

  it("goes through every track before repeating one", () => {
    const list = ["a", "b", "c"].map((id) => track(id, "calm", null));
    const played: string[] = [];
    for (let i = 0; i < 6; i++) {
      const t = pickTrack(list, "calm")!;
      t.last_used_at = new Date(Date.UTC(2026, 11, 24, i)).toISOString();
      played.push(t.id);
    }
    expect(played).toEqual(["a", "b", "c", "a", "b", "c"]);
  });
});

it("asks for a name and a license", () => {
  expect(MusicDetailsSchema.safeParse({ title: " ", mood: "calm", start_at: 0, license: "x" }).success).toBe(false);
  expect(MusicDetailsSchema.safeParse({ title: "Rain", mood: "calm", start_at: 0, license: "" }).success).toBe(false);
  expect(MusicDetailsSchema.parse({ title: "Rain", mood: "calm", start_at: "4.5", license: "Artlist" }).start_at).toBe(4.5);
});
