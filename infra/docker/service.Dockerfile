# syntax=docker/dockerfile:1.7
# One Dockerfile for every microservice. Build from the repo root:
#   docker build -f infra/docker/service.Dockerfile --build-arg SERVICE=identity -t ryh/identity-service .
#
# Stages: deps (cached install) → build (only the target service and its packages)
# → runtime (production deps only, non-root, tini as PID 1, health check).

ARG NODE_VERSION=22-alpine

FROM node:${NODE_VERSION} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
ARG SERVICE
RUN test -n "$SERVICE" || (echo "--build-arg SERVICE is required" && exit 1)
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@ryh/${SERVICE}-service...
RUN pnpm deploy --filter=@ryh/${SERVICE}-service --prod /out

FROM node:${NODE_VERSION} AS runtime
ARG SERVICE
ARG PORT=3000
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="ryh-${SERVICE}-service" \
      org.opencontainers.image.source="https://github.com/kaltech/ryh-api" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV NODE_ENV=production PORT=${PORT} NODE_OPTIONS="--enable-source-maps"
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE ${PORT}
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" >/dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
