# Long-running worker (polls the jobs table). Build from the repo root:
#   docker build -f worker/Dockerfile -t marketing-autopilot-worker .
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
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out /app
USER node
CMD ["node", "dist/index.js"]
