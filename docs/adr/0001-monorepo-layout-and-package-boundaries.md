# 0001. Monorepo layout and package boundaries

Date: 2026-11-27 · Status: Accepted

## Context

The brief requires a Turborepo monorepo whose pipeline does real work, and evaluates where package boundaries are drawn. Three processes exist (API, worker, web UI). Domain rules (evidence, normalisation, carry-over) must be testable without a database, and the web app must not be able to reach the database.

## Decision

pnpm workspaces + Turborepo, with:

- `apps/api` (Fastify), `apps/worker` (BullMQ consumer + reconciler), `apps/web` (Next.js App Router).
- `packages/core`: pure domain logic. No I/O, no framework, no other workspace package.
- `packages/contracts`: zod schemas for HTTP DTOs and the job payload. May import `core` types only. The only workspace package `web` may import.
- `packages/db`: Prisma schema, migrations, seed, client factory and the guarded data-access functions (claim, heartbeat, fenced commit, supersede, reconcile scan). Database invariants live next to the schema that defines them.
- `packages/tsconfig`, `packages/eslint-config`: shared strict configuration.

Workspace packages are _compiled_ (`tsc` to `dist/`, `exports` pointing at `dist`), so `turbo run build` has a real dependency graph (`dependsOn: ["^build"]`) and production images run plain JavaScript. Boundaries are enforced with `no-restricted-imports` rules in each package's ESLint config.

## Consequences

- Domain logic gets fast unit tests; database behaviour gets integration tests against real Postgres.
- `contracts` is an addition to the initial plan. It removes the temptation for `web` to import `core` or `db` and keeps API and UI types in lockstep.
- Compiled packages mean a change in `core` needs a rebuild before consumers see it; `turbo watch`/`dev` handles that locally.
- Eight workspace packages (three apps, five packages) is more ceremony than a single app, accepted because the boundaries are part of what is evaluated and each package has one reason to change.
