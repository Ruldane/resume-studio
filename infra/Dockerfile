# syntax=docker/dockerfile:1.7
# Resume Studio image: one image runs the web app, the worker and the one-shot migrate/seed task
# (docker-compose.yml selects the command). Build context is the repository root.
ARG NODE_VERSION=24.11.1

# ---------------------------------------------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
# Keep in sync with "packageManager" in package.json (corepack cannot unpack pnpm 12, so it is installed with npm).
ARG PNPM_VERSION=12.18.0
RUN npm install -g pnpm@${PNPM_VERSION} && pnpm --version
WORKDIR /app

# ---------------------------------------------------------------------------------------------------------------
# Dependencies are fetched from the lockfile alone, so this layer is reused until the lockfile changes.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch --frozen-lockfile

# ---------------------------------------------------------------------------------------------------------------
FROM deps AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --offline --frozen-lockfile
# `next build` needs no database or secrets: every page that reads data is dynamic.
RUN pnpm build

# ---------------------------------------------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DRIVER=local \
    STORAGE_PATH=/data/objects \
    # Paths that cannot be inferred once code is bundled or run from a different working directory:
    MIGRATIONS_FOLDER=/app/packages/db/drizzle \
    SKILLS_BUILTIN_ROOT=/app/packages/skills/builtin \
    RENDERER_FONTS_ROOT=/app/packages/renderer/node_modules \
    # The PDF renderer drives the distro Chromium installed below (no browser download at runtime).
    RENDERER_CHROMIUM_PATH=/usr/bin/chromium
# Chromium plus the libraries and fonts it needs for headless PDF rendering. Packages come from Debian only.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/objects \
 && chown -R node:node /data /app
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
# tini reaps Chromium child processes and forwards SIGTERM so the worker can drain gracefully.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["pnpm", "--filter", "@resume-studio/web", "start"]
