# syntax=docker/dockerfile:1.7
#
# SPOOLROOM production image: Next.js standalone server on Node 24 (Debian bookworm, glibc).
# Build:  docker build -t spoolroom/app .
# Run:    see docker-compose.yml (Caddy in front, SQLite on the /data volume).

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------------------------
# base: Node + pnpm (version pinned by package.json "packageManager" via corepack)
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
# The corepack bundled with Node can lag behind npm registry signing keys, so install a newer
# one, pinned exactly so builds are reproducible. Bump deliberately: npm view corepack version
RUN npm install --global --no-fund --no-audit corepack@0.37.0 \
 && corepack enable pnpm
WORKDIR /app

# ---------------------------------------------------------------------------------------------
# deps: install exactly what the lockfile says
# ---------------------------------------------------------------------------------------------
FROM base AS deps
# Toolchain only in case a native prebuild is missing for this platform and node-gyp must
# compile from source (better-sqlite3 ships prebuilds; @node-rs/argon2 ships per-platform
# packages). Never reaches the runtime image.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Resolve the pinned pnpm once so later steps work offline.
RUN corepack install
RUN --mount=type=cache,id=spoolroom-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# ---------------------------------------------------------------------------------------------
# build: next build -> .next/standalone
# ---------------------------------------------------------------------------------------------
FROM deps AS build
COPY . .
# Build never needs the real database; point it somewhere harmless just in case.
ENV NODE_ENV=production \
    DATABASE_PATH=/tmp/build.db
# Migrations are applied at server start from ./drizzle; an image without them would boot
# against an empty schema. Fail the build instead. (public/ may be absent from a fresh
# checkout until serwist writes sw.js; the runtime stage COPYs it, so make sure it exists.)
RUN test -f drizzle/meta/_journal.json \
      || { echo 'drizzle/meta/_journal.json missing: migrations are not in the build context' >&2; exit 1; } \
 && mkdir -p public \
 && pnpm build \
 && rm -f .next/standalone/.env .next/standalone/.env.production \
 && node ops/docker/copy-native-modules.mjs .next/standalone better-sqlite3 @node-rs/argon2 mqtt sharp

# ---------------------------------------------------------------------------------------------
# runtime: minimal, non-root, no build tools, no package manager needed
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ARG APP_UID=10001
ARG APP_GID=10001
# TZ: dates are local to the owner's zone (docker-compose.yml can override it via SPOOLROOM_TZ).
# Node's bundled ICU carries the zone data, so no tzdata package is needed.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATABASE_PATH=/data/spoolroom.db \
    TZ=UTC

RUN groupadd --system --gid ${APP_GID} spoolroom \
 && useradd --system --uid ${APP_UID} --gid ${APP_GID} --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin spoolroom \
 && mkdir -p /data \
 && chown ${APP_UID}:${APP_GID} /data \
 && chmod 0750 /data

WORKDIR /app
# Application files stay owned by root: the server process can read but never modify its code.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# instrumentation.ts runs migrations from process.cwd()/drizzle on every start.
COPY --from=build /app/drizzle ./drizzle
# Used by ops/server/backup.sh via `docker compose exec`.
COPY --from=build /app/ops/docker/sqlite-backup.mjs ./ops/sqlite-backup.mjs
# Owner account recovery link, run by hand on the server (ops/server/recover-owner.sh, docs/self-hosting.md).
COPY --from=build /app/ops/docker/recover-owner.mjs ./ops/recover-owner.mjs
# Next's runtime cache (image optimizer, fetch cache) is the only writable path under /app.
# Compose mounts a tmpfs over it because the root filesystem is read-only there.
RUN mkdir -p .next/cache && chown ${APP_UID}:${APP_GID} .next/cache

# Prove the native addons load in the final image (glibc, correct platform binary, complete copy).
RUN node -e "const D=require('better-sqlite3');const db=new D(':memory:');if(db.prepare('select 1 as ok').get().ok!==1)process.exit(1);db.close();const a=require('@node-rs/argon2');if(!a.verifySync(a.hashSync('probe'),'probe'))process.exit(1);if(typeof require('mqtt').connect!=='function')process.exit(1);const sh=require('sharp');sh({create:{width:4,height:4,channels:3,background:'#808080'}}).webp().toBuffer().then(b=>{if(b.length<8)process.exit(1);console.log('native modules ok')},()=>process.exit(1))"

USER ${APP_UID}:${APP_GID}
VOLUME ["/data"]
EXPOSE 3000

# No curl in slim images; Node 24 has fetch built in.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "server.js"]
