import { describe, expect, it } from "vitest";
import { withLock } from "./locks";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("withLock", () => {
  it("runs calls with the same key one after another, in order", async () => {
    const seen: string[] = [];
    const step = (name: string, ms: number) => withLock("a", async () => (seen.push(`${name}+`), await wait(ms), seen.push(`${name}-`)));
    await Promise.all([step("1", 15), step("2", 1), step("3", 1)]);
    expect(seen).toEqual(["1+", "1-", "2+", "2-", "3+", "3-"]);
  });
  it("lets other keys through and survives a failure", async () => {
    const seen: string[] = [];
    const failed = withLock("a", async () => (await wait(15), seen.push("a"), Promise.reject(new Error("boom"))));
    const next = withLock("a", async () => "next");
    await withLock("b", async () => seen.push("b"));
    await expect(failed).rejects.toThrow("boom");
    expect(await next).toBe("next");
    expect(seen).toEqual(["b", "a"]);
  });
});
