import type { NextConfig } from "next";

// One .env at the repo root is shared by web and worker. The web scripts load it with
// scripts/with-root-env.mjs before Next starts. Loading it here with @next/env
// doesn't work: Next re-reads web/.env* after the config and resets process.env, wiping it.
// On a host like Vercel the variables come from the platform instead.

const nextConfig: NextConfig = {
  // Every dashboard page is per-user and dynamic; Cache Components buys nothing here.
  transpilePackages: ["@ma/core"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
