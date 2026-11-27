# Builds one Node.js workspace package into a small production image.
#   @lomi/api     HTTP API            (default command: node dist/main.js)
#   @lomi/worker  extraction worker   (default command: node dist/main.js)
#   @lomi/db      migrations + seed   (command set in docker-compose.yml; includes fixtures/)
# Usage: docker build -f docker/node-service.Dockerfile --build-arg PACKAGE=@lomi/api .
ARG NODE_IMAGE=node:24.22.3-slim

# OpenSSL is required by Prisma: its install script detects the libssl version to pick the
# schema-engine binary, and `prisma migrate deploy` links against it. Node bundles its own.
FROM ${NODE_IMAGE} AS os
RUN apt-get update \
  && apt-get install --yes --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

FROM os AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1
# pnpm's version comes from "packageManager" in package.json.
RUN corepack enable pnpm
WORKDIR /repo

# Prune the workspace to PACKAGE and its internal dependencies (Turborepo Docker guide).
FROM base AS pruner
ARG PACKAGE
# Keep in sync with "turbo" in the root package.json.
ARG TURBO_VERSION=2.11.13
COPY . .
RUN npx --yes "turbo@${TURBO_VERSION}" prune "${PACKAGE}" --docker

# Install from package manifests first so the dependency layer is cached across source edits.
FROM base AS builder
ARG PACKAGE
COPY --from=pruner /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store
COPY --from=pruner /repo/out/full/ .
RUN pnpm turbo run build --filter="${PACKAGE}"
# Self-contained production folder: dist, package.json and production dependencies only.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter="${PACKAGE}" deploy --prod --legacy --store-dir /pnpm/store /prod/app
# The seed (in @lomi/db) reads the sample documents; no other image needs them.
COPY --from=pruner /repo/fixtures /repo/fixtures
RUN if [ "${PACKAGE}" = "@lomi/db" ]; then cp -r /repo/fixtures /prod/app/fixtures; fi

FROM os AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=builder --chown=node:node /prod/app ./
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
