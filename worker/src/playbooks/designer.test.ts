import { EMPTY_VISUAL, type KitForPrompt } from "@ma/core";
import { describe, expect, it } from "vitest";
import type { StructuredStream } from "../claude";
import { buildTemplate, refineTemplate, type TemplateBuildInput } from "./designer";

const brand = { name: "Flashblock", product_facts: "", voice: "", banned_claims: [], cta: "", app_store_url: null };
const kit: KitForPrompt = { visual: { ...EMPTY_VISUAL, colors: [{ id: "a", name: "Orange", hex: "#FF984B", role: "Primary" }] }, assets: [] };
const image = (label: string) => ({ label, block: { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: "" } } });
const layout = (name: string, role: "hook" | "body" | "cta") => ({
  name,
  role,
  description: "",
  html: "<h1>{{headline}}</h1>",
  fields: [{ name: "headline", description: "", max_chars: 40 }],
});
const slide = (name: string) => ({ layout: name, fields: [{ name: "headline", value: "Hello" }] });
const output = {
  template: { style_summary: "", fonts: [], css: ".slide { background: #FF984B }", layouts: [layout("hook", "hook"), layout("tip", "body"), layout("cta", "cta")], slide_count: { min: 3, max: 5 } },
  sample_slides: [slide("hook"), slide("tip"), slide("cta")],
};

/** Runs a build or refine with a fake Claude and returns the text it was sent. */
async function sent(run: (call: StructuredStream) => Promise<unknown>) {
  let text = "";
  const call = (async (req: { system: string; messages: { content: unknown }[] }) => {
    text = `${req.system}\n${(req.messages[0]!.content as { type: string; text?: string }[]).map((b) => b.text ?? "[image]").join("\n")}`;
    return output;
  }) as unknown as StructuredStream;
  await run(call);
  return text;
}
const models = { master: "m", localize: "l" };
const base: TemplateBuildInput = { brand, playbookPrompt: "Study tips", references: [], kit, kitImages: [] };

describe("template look", () => {
  it("copies the reference when there is one", async () => {
    const text = await sent((c) => buildTemplate(c, models, { ...base, references: [image("Reference slide 1:")] }));
    expect(text).toContain("The images above are the reference carousel, in order (1 slides).");
    expect(text).toContain("<matching>");
    expect(text).not.toContain("<design_prompt>");
    expect(text).not.toContain("<design_direction>");
  });
  it("designs from the brand kit and the design prompt otherwise", async () => {
    const text = await sent((c) => buildTemplate(c, models, { ...base, designPrompt: "Huge headlines, lots of space" }));
    expect(text).toContain("<design_prompt>\nHuge headlines, lots of space\n</design_prompt>");
    expect(text).toContain("<design_direction>");
    expect(text).toContain("#FF984B");
    expect(text).not.toContain("<matching>");
    expect(text).not.toMatch(/the reference (uses|shows|emphasises)|reference's length/);
  });
  it("works with an empty design prompt", async () => {
    expect(await sent((c) => buildTemplate(c, models, { ...base, designPrompt: "" }))).toContain("use your own judgement");
  });
  it("refines against the design prompt instead of a reference", async () => {
    const extra = { current: output, rendered: [image("Rendered slide 1:")], overflow: [] };
    const fromKit = await sent((c) => refineTemplate(c, models, { ...base, designPrompt: "Huge headlines", ...extra }));
    expect(fromKit).toContain("strict art director");
    expect(fromKit).not.toMatch(/Reference carousel:|Compare your rendered slides/);
    expect(await sent((c) => refineTemplate(c, models, { ...base, ...extra }))).toContain("Compare your rendered slides with the reference");
  });
});
