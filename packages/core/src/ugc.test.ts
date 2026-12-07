import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildUgcPrompt, UGC_BRIEF_FIELDS, UGC_CSV_EXAMPLE, UGC_CSV_TEMPLATE } from "./ugc";

const docs = (name: string) => fileURLToPath(new URL(`../../../docs/ugc/${name}`, import.meta.url));
const CUT = "\n---8<---\n";

describe("UGC prompt", () => {
  it("leaves placeholders for empty fields and fills given ones", () => {
    expect(buildUgcPrompt()).toContain("- Brand: {{Brand, e.g. Flashblock}}");
    const p = buildUgcPrompt({ brand: "Acme", markets: " US,\n UK " });
    expect(p).toContain("- Brand: Acme\n");
    expect(p).toContain("- Target markets: US, UK\n");
    expect(p.match(/\{\{/g)).toHaveLength(UGC_BRIEF_FIELDS.length - 2 + 1); // +1: the "{{placeholder}}" instruction
  });

  // Run with UPDATE_DOCS=1 to rewrite the docs from the code.
  it("matches docs/ugc", () => {
    const path = docs("AGENT-PROMPT.md");
    const doc = readFileSync(path, "utf8");
    const parts = doc.split(CUT);
    expect(parts).toHaveLength(3);
    const [before, , after] = parts;
    const expected = `${before}${CUT}\n${buildUgcPrompt()}${CUT}${after}`;
    if (process.env.UPDATE_DOCS) {
      writeFileSync(path, expected);
      writeFileSync(docs("creators-template.csv"), UGC_CSV_TEMPLATE);
      writeFileSync(docs("creators-example.csv"), UGC_CSV_EXAMPLE);
    }
    expect(readFileSync(path, "utf8")).toBe(expected);
    expect(readFileSync(docs("creators-template.csv"), "utf8")).toBe(UGC_CSV_TEMPLATE);
    expect(readFileSync(docs("creators-example.csv"), "utf8")).toBe(UGC_CSV_EXAMPLE);
  });
});
