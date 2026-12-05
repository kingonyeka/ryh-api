# syntax=docker/dockerfile:1
# Coaching service image. Build from the REPO ROOT (the build needs the shared packages):
#   docker build -f apps/coaching/Dockerfile -t ryh-coaching .

ARG NODE_VERSION=22

# ── 1. build: install everything, compile coaching and the packages it uses ──
FROM node:${NODE_VERSION}-alpine AS build
RUN npm install -g corepack@latest && corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm turbo run build --filter=@ryh/coaching...

# ── 2. deps: production dependencies only (no TypeScript, Jest, ESLint…) ──
FROM node:${NODE_VERSION}-alpine AS deps
RUN npm install -g corepack@latest && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/coaching/package.json apps/coaching/
COPY packages/auth/package.json packages/auth/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/events/package.json packages/events/
COPY packages/http/package.json packages/http/
COPY packages/logger/package.json packages/logger/
COPY packages/observability/package.json packages/observability/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@ryh/coaching..."

# ── 3. runtime: the small image that actually runs ──
FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=deps --chown=node:node /app ./
COPY --from=build --chown=node:node /repo/packages/auth/dist packages/auth/dist
COPY --from=build --chown=node:node /repo/packages/config/dist packages/config/dist
COPY --from=build --chown=node:node /repo/packages/db/dist packages/db/dist
COPY --from=build --chown=node:node /repo/packages/events/dist packages/events/dist
COPY --from=build --chown=node:node /repo/packages/http/dist packages/http/dist
COPY --from=build --chown=node:node /repo/packages/logger/dist packages/logger/dist
COPY --from=build --chown=node:node /repo/packages/observability/dist packages/observability/dist
COPY --from=build --chown=node:node /repo/apps/coaching/dist apps/coaching/dist
COPY --from=build --chown=node:node /repo/apps/coaching/drizzle apps/coaching/drizzle

# Never run as root.
USER node
ENV PORT=3004
EXPOSE 3004

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" || exit 1

# Migrations are a separate step (Render pre-deploy command):
#   node apps/coaching/dist/migrate.js
CMD ["node", "apps/coaching/dist/main.js"]