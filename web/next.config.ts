import type { NextConfig } from "next";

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
