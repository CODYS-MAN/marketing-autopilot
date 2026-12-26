import { describe, expect, it } from "vitest";
import { buildMasterMessage, buildSystemPrompt, buildTranscreateMessage, Copywriter, type StructuredCall, writeValidated } from "./copywriter";

const brand = {
  name: "Flashblock",
  product_facts: "Flashcards that unlock blocked apps.",
  voice: "Friendly, direct.",
  banned_claims: ["guaranteed"],
  cta: "Download Flashblock",
  app_store_url: "https://apps.apple.com/app/id1",
  default_hashtags: ["studytok"],
};

function scripted(outputs: { caption: string; hashtags: string[] }[]) {
  const calls: Parameters<StructuredCall>[0][] = [];
  const call: StructuredCall = async (args) => {
    calls.push(args);
    const o = outputs[Math.min(calls.length - 1, outputs.length - 1)]!;
    return { ...o, notes: "n" };
  };
  return { call, calls };
}

describe("writeValidated", () => {
  it("returns the first valid output", async () => {
    const { call, calls } = scripted([{ caption: "Study smarter", hashtags: ["#study"] }]);
    const r = await writeValidated(call, { model: "m", system: "s", first: { role: "user", content: "go" } }, { bannedClaims: [], glossary: [] });
    expect(r).toMatchObject({ attempts: 1, issues: [], output: { hashtags: ["study"] } });
    expect(calls).toHaveLength(1);
  });

  it("feeds validation issues back and retries", async () => {
    const { call, calls } = scripted([
      { caption: "Guaranteed results", hashtags: [] },
      { caption: "Real results", hashtags: [] },
    ]);
    const r = await writeValidated(call, { model: "m", system: "s", first: { role: "user", content: "go" } }, { bannedClaims: ["guaranteed"], glossary: [] });
    expect(r.attempts).toBe(2);
    expect(r.issues).toEqual([]);
    const second = calls[1]!.messages;
    expect(second).toHaveLength(3);
    expect(second[1]!.role).toBe("assistant");
    expect(String(second[2]!.content)).toContain('banned claim "guaranteed"');
  });

  it("gives up after maxAttempts and reports remaining issues", async () => {
    const { call, calls } = scripted([{ caption: "Guaranteed", hashtags: [] }]);
    const r = await writeValidated(call, { model: "m", system: "s", first: { role: "user", content: "go" } }, { bannedClaims: ["guaranteed"], glossary: [] }, 2);
    expect(calls).toHaveLength(2);
    expect(r.issues.map((i) => i.code)).toEqual(["banned_claim"]);
  });

  it("checks do-not-translate glossary terms against the master", async () => {
    const { call } = scripted([{ caption: "Prueba la app", hashtags: [] }, { caption: "Prueba Flashblock", hashtags: [] }]);
    const w = new Copywriter(call, { master: "opus", localize: "sonnet" });
    const r = await w.transcreate({
      brand: { ...brand, app_store_url: null },
      glossary: [{ term: "Flashblock" }],
      mediaKind: "image",
      briefTitle: "",
      briefNotes: "",
      locale: "es-ES",
      master: { caption: "Try Flashblock", hashtags: [] },
    });
    expect(r.attempts).toBe(2);
    expect(r.output.caption).toBe("Prueba Flashblock");
  });

  it("routes master to the master model and transcreation to the localize model", async () => {
    const { call, calls } = scripted([{ caption: "ok", hashtags: [] }]);
    const w = new Copywriter(call, { master: "opus", localize: "sonnet" });
    const ctx = { brand: { ...brand, app_store_url: null }, glossary: [], mediaKind: "image" as const, briefTitle: "", briefNotes: "" };
    await w.writeMaster({ ...ctx, images: [] });
    await w.transcreate({ ...ctx, locale: "de-DE", master: { caption: "ok", hashtags: [] } });
    expect(calls.map((c) => c.model)).toEqual(["opus", "sonnet"]);
  });

  it("sends every kind of caption back when the store link is missing", async () => {
    const good = "Hook\nScreenshot this and tap the link:\napps.apple.com/app/id1";
    const ctx = { brand, glossary: [], mediaKind: "carousel" as const, briefTitle: "", briefNotes: "" };
    const master = { caption: "Hook", hashtags: [] };
    for (const write of [
      (w: Copywriter) => w.writeMaster({ ...ctx, images: [] }),
      (w: Copywriter) => w.transcreate({ ...ctx, locale: "es-ES", master }),
      (w: Copywriter) => w.writeReel({ ...ctx, locale: "en-US", master }),
      (w: Copywriter) => w.writeTikTok({ ...ctx, locale: "en-US", master }),
    ]) {
      const { call } = scripted([{ caption: "Hook\nLink in bio", hashtags: [] }, { caption: good, hashtags: [] }]);
      const r = await write(new Copywriter(call, { master: "opus", localize: "sonnet" }));
      expect([r.attempts, r.output.caption]).toEqual([2, good]);
    }
  });
});

describe("prompts", () => {
  it("system prompt carries banned claims, limits and glossary", () => {
    const s = buildSystemPrompt({ brand, glossary: [{ term: "Flashblock" }, { term: "Screen Time", translation: "Tiempo de uso" }], mediaKind: "image", briefTitle: "", briefNotes: "" });
    expect(s).toContain('"guaranteed"');
    expect(s).toContain("2200");
    expect(s).toContain('"Flashblock" → never translate');
    expect(s).toContain('"Screen Time" → always "Tiempo de uso"');
  });
  it("captions show the store link for a screenshot, and Instagram ones the link in bio too", () => {
    const ctx = { brand, glossary: [], mediaKind: "carousel" as const, briefTitle: "", briefNotes: "" };
    const tiktok = buildSystemPrompt({ ...ctx, platform: "tiktok" });
    expect(tiktok).toContain('Never write "link in bio"');
    expect(tiktok).toContain("exactly as written: apps.apple.com/app/id1\n");
    expect(buildSystemPrompt({ ...ctx, platform: "tiktok", brand: { ...brand, app_store_url: null } })).not.toContain("screenshot");
    const instagram = buildSystemPrompt(ctx);
    expect(instagram).toContain("exactly as written: apps.apple.com/app/id1\n");
    expect(instagram).toContain("Get the app from the link in the BIO, or take a screenshot and tap this link:");
    expect(buildSystemPrompt({ ...ctx, brand: { ...brand, app_store_url: null } })).toContain('Point to "link in bio"');
  });
  it("transcreation prompt names the locale and includes the reviewer note", () => {
    const m = buildTranscreateMessage({
      brand, glossary: [], mediaKind: "video", briefTitle: "", briefNotes: "", locale: "pt-BR",
      master: { caption: "Hi", hashtags: ["a"] }, note: "less formal",
    });
    expect(String(m.content)).toContain("pt-BR");
    expect(String(m.content)).toContain("less formal");
  });
  it("a reel's frames go to Claude, with a prompt that says they are frames", () => {
    const frame = { mediaType: "image/jpeg" as const, base64: "AAAA" };
    const base = { brand, glossary: [], mediaKind: "video" as const, briefTitle: "", briefNotes: "Timer app demo" };
    const withFrames = buildMasterMessage({ ...base, images: [frame, frame, frame] });
    const blocks = withFrames.content as { type: string; text?: string }[];
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(3);
    expect(blocks.at(-1)!.text).toContain("3 frames from it are attached, in order");
    const noFrames = buildMasterMessage({ ...base, images: [] });
    expect((noFrames.content as { text?: string }[]).at(-1)!.text).toContain("You cannot see the video");
  });
});
