import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  // @ma/core ships TypeScript source; bundle it. Its runtime deps are listed in worker/package.json.
  noExternal: ["@ma/core"],
});
