# Long-running worker (polls the jobs table). Build from the repo root:
#   docker build -f worker/Dockerfile -t marketing-autopilot-worker .
# On Fly.io: fly deploy --ha=false (settings in fly.toml at the repo root).
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
# Workspace manifests (web is only needed so the lockfile matches the workspace).
COPY web/package.json web/package.json
COPY packages/core packages/core
COPY worker worker
RUN pnpm install --frozen-lockfile --filter "worker..."
RUN pnpm --filter worker build \
 && pnpm --filter worker deploy --prod /out \
 && cp -r worker/dist /out/dist

FROM node:22-slim
# Chromium draws the carousel slides (worker/src/render/renderer.ts). Templates load their own
# fonts from Google Fonts; these are the fallbacks: Noto for Latin, Cyrillic and Greek text and
# colour emoji, Liberation in place of Arial, Helvetica and Times. ffmpeg turns slides into Reels.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ffmpeg fonts-noto-core fonts-noto-color-emoji fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV CHROME_PATH=/usr/bin/chromium
WORKDIR /app
COPY --from=build /out /app
USER node
CMD ["node", "dist/index.js"]
