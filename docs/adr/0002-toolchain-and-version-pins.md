# 0002. Toolchain and version pins

Date: 2026-11-27 · Status: Accepted

## Context

All dependencies are pinned to exact versions. "Latest" on npm is not always the right pin: several current majors break tools we depend on. Each choice below was checked against the package's published peer ranges, release notes or a local reproduction on 2026-11-27.

## Decision

| Tool | Pin | Why not the newest |
|---|---|---|
| Node.js | 26 (Active LTS "Lithium"), images `node:26.13.1-slim` | n/a, current LTS |
| pnpm | 10.34.9 via `packageManager` | pnpm 12 ships a new binary layout; pnpm 10.12 could not auto-switch to it ("Failed to switch pnpm to v12.23.0", reproduced locally). Reviewers' machines commonly have pnpm 9/10, which auto-switch to 10.34.9. |
| TypeScript | 6.0.3 | TypeScript 7 (native port) is not supported by typescript-eslint 8.74 (peer `typescript <6.1.0`), and `eslint-config-next` needs the TS 6 compiler API. |
| ESLint | 9.39.5 | ESLint 10 is out, but `eslint-plugin-react`, `eslint-plugin-import` and `eslint-plugin-jsx-a11y` (pulled in by `eslint-config-next`) cap their peer range at ESLint 9. |
| Turborepo | 2.11.13 | n/a |
| Prisma | 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) | The `prisma` package's `latest` tag points at `8.0.0-rc.36` while `@prisma/client`'s points at 7.10.1. We pin the stable 7.x line for both. |
| Next.js / React | 16.4.6 / 19.3.1 | n/a |
| Fastify | 5.12.8 | n/a (6.0 is alpha) |
| BullMQ | 6.7.10 with ioredis 6.1.0 | n/a; ioredis is an optional peer in BullMQ 6 and must be installed explicitly |
| Vitest | 5.1.2 with Vite 8.4.0 | n/a; Vite is a required peer |
| zod | 4.6.7 | n/a |
| Postgres / Redis images | `postgres:18.7`, `redis:8.12.0` | n/a |

Later packages (Anthropic SDK, unpdf, multipart) are pinned when introduced, with the same check.

## Consequences

- Renovate-style upgrades are deliberate: bump, read the release notes, run the full pipeline.
- When typescript-eslint supports TypeScript 7, or `eslint-config-next`'s plugins support ESLint 10, revisit this record.
- TypeScript 6 changed defaults (`types: []`, `rootDir` = tsconfig directory, `strict: true`), so the shared presets set `types` and `rootDir` explicitly.
