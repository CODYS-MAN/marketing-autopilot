import { SLIDE_FILES_URL, slideDocument } from "@ma/core";
import { describe, expect, it } from "vitest";
import { moveBigFiles } from "./renderer";

const big = (byte: number) => Buffer.alloc(90_000, byte).toString("base64");

describe("moveBigFiles", () => {
  it("copes with a font of several MB", () => {
    const files = new Map();
    const font = Buffer.alloc(7_000_000, 7);
    expect(moveBigFiles(`a url("data:font/otf;base64,${font.toString("base64")}") b`, files)).toMatch(/^a url\("https:\/\/slide-files\.invalid\/[0-9a-f]{16}"\) b$/);
    expect([...files.values()][0].body.equals(font)).toBe(true);
  });
  it("serves big images and fonts once for all slides, and leaves small ones inside", () => {
    const files = new Map();
    const small = "data:image/png;base64,iVBORw0KGgo=";
    const doc = (img: string) => slideDocument({ fonts: [], css: "h1 { font-family: Brand }" }, `<img src="${img}"><img src="${small}">`, `@font-face { font-family: "Brand"; src: url("data:font/otf;base64,${big(1)}") format("opentype"); }`);
    const a = moveBigFiles(doc(`data:image/png;base64,${big(2)}`), files);
    const b = moveBigFiles(doc(`data:image/png;base64,${big(3)}`), files);
    expect(a.length + b.length).toBeLessThan(4000);
    expect(a).toContain(small);
    expect([...files.values()].map((f) => f.contentType)).toEqual(["font/otf", "image/png", "image/png"]);
    expect([...files.values()][1].body.equals(Buffer.alloc(90_000, 2))).toBe(true);
    for (const url of a.match(/https:\/\/slide-files[^"]+/g) ?? []) if (url !== SLIDE_FILES_URL) expect(files.has(url)).toBe(true);
  });
});
