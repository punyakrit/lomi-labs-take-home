# Status

Living record of what is done, what is next and what is open. Updated at the end of every step.
Deadline (BRIEF.md): **Sat 28 Nov 2026, 23:59 UTC**.

Last updated: 2026-11-27, end of Step 1.

## Done

### Step 0: design and foundation

- `docs/DESIGN.md`: goals, architecture, data model, run state machine, Redis/Postgres consistency, API contract, evidence and carry-over algorithms, failure-mode table, testing strategy, scale-up.
- `docs/adr/`: 14 decision records, including where the design departs from the initial plan (DESIGN section 12).
- `AGENTS.md` (operating manual) and `CLAUDE.md` (imports it).
- Monorepo: pnpm 10 workspaces + Turborepo 2.11. `apps/api` (Fastify: health, readiness, request ids, graceful shutdown), `apps/worker` (health endpoint, graceful shutdown), `apps/web` (Next.js 16, standalone output, health route), `packages/core`, `packages/contracts`, `packages/db` (Prisma 7 with the pg adapter, no models yet), shared `tsconfig` and `eslint-config` with import-boundary rules.
- Turbo pipeline: `generate` (Prisma) before `build`/`typecheck`/`lint`/`test`; upstream `^build` dependencies; web lint/typecheck after its own build; shared config files in `globalDependencies`.
- Docker: `docker/node-service.Dockerfile` (api, worker, migrate; turbo prune, cached pnpm install, `pnpm deploy --prod`, non-root), `docker/web.Dockerfile` (Next standalone). `docker-compose.yml` with health checks and dependency ordering; Redis without persistence.
- CI: `.github/workflows/ci.yml` (format, lint, typecheck, test, build; image build and stack smoke test).

Verification results: see "Step 0 verification" below. GitHub Actions run `46001493799` (commit `2c2bb6f`) passed both jobs.

### Step 1: data model, domain core, seed, upload/read API

- **Data model** (`packages/db`): one `init` migration for the full model in DESIGN section 3. The two partial unique indexes are declared in `schema.prisma` (Prisma `partialIndexes` preview); CHECK constraints and append-only triggers are hand-written (ADR 0015). `review.sequence` defines the latest review.
- **Domain core** (`packages/core`, written test-first against the real parsed fixture text): field catalogue checked against `fixtures/expected-fields.json`; strict normalisers for string, date, money, number and percent; whitespace-normalised quote locator with offsets mapped to the original text; field validator producing every gap reason; review-state, progress and document-status rules. The parsed text of each fixture is stored in `packages/core/test-fixtures/`.
- **Contracts** (`packages/contracts`): request and response schemas for the document endpoints, RFC 9457 problem details, the extraction queue contract.
- **Writes**: `createDocument` and `addVersion`, each one transaction; `addVersion` locks the document's version counter and supersedes older active runs in the same transaction.
- **Seed**: version 1 of each fixture through the same write path, Postgres only, idempotent even when two seeds race. Runs in the Compose `migrate` service after `prisma migrate deploy`.
- **API**: `POST /documents`, `POST /documents/:id/versions`, `GET /documents`, `GET /documents/:id`, `GET /documents/:id/versions/:number`; multipart in any field order with a streamed size limit and `%PDF-` check; problem details for every error; responses validated against the contracts; commit, then a fail-fast enqueue with `jobId = runId`; readiness requires Postgres and reports Redis.
- **Tests**: 129 unit tests and 33 integration tests on real Postgres and Redis (hermetic per-package test databases), including a migrations-vs-schema drift check. CI has a new integration job and the stack smoke test checks the seed.

Bugs found by the new tests and fixed:

- Reads made several queries without a snapshot; with concurrent uploads the current version could show a superseded run. Read models now use one `REPEATABLE READ` transaction.
- The BullMQ queue never enqueued anything: `skipWaitingForReady` plus a disabled offline queue made BullMQ's start-up `INFO` fail, and BullMQ caches that failure. The dispatcher now lets BullMQ wait for the connection and defers at once when Redis is not connected.
- The append-only triggers first raised SQLSTATE `restrict_violation`, which Prisma reports as a foreign-key error (P2003). They now raise the default `raise_exception`.

## Next

| Step | Scope                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2    | Worker: BullMQ consumer, claim/heartbeat/fenced commit, reconciler, unpdf parsing, Anthropic structured output, attempt log; failure-mode integration tests; model comparison (Haiku 5.5, Sonnet 5.5, Opus 5.5) and default-model ADR |
| 3    | Re-extraction: carry-over, supersede, reviews, progress endpoint                                                                                                                                                                      |
| 4    | Review UI: list, detail with evidence highlighting, approve/correct, gaps, previous values, polling                                                                                                                                   |
| 5    | README, Compose smoke script, final pass on docs                                                                                                                                                                                      |
| 6    | Deployment behind HTTPS with the same Compose file (host chosen by the owner)                                                                                                                                                         |

## Decisions from review (2026-11-27)

- DESIGN section 12 changes approved.
- No default model until Step 2 measures Haiku 5.5, Sonnet 5.5 and Opus 5.5 on the fixtures (accuracy, gaps, latency, tokens, cost from the official pricing page). Refusal fallback only if the docs confirm it works with structured output. Any price or ratio in the docs must cite the pricing page and the date checked.
- The owner adds `ANTHROPIC_API_KEY` to `.env` before Step 2; it is never read or printed here.
- Repository: private `punyakrit/lomi-labs-take-home`, public at submission.
- A live deployment is in scope as the last step.

## Deviations from the Step 1 instructions

- **Partial unique indexes are declared in `schema.prisma`, not hand-written.** Prisma 7.10 supports them (preview `partialIndexes`), and an index that exists only in hand-written SQL is one that `prisma migrate diff` reports as to be dropped. Predicates are written in Postgres's canonical form; a test fails on any drift. CHECK constraints and triggers, which Prisma cannot express, are hand-written (ADR 0015).
- **Additions not asked for**: CHECK constraints and append-only triggers in the database, `review.sequence`, the `REPEATABLE READ` read snapshot, and a migrations-vs-schema drift test.

## Open questions

None at the moment.

## Step 1 verification

Run on 2026-11-27 against commit `2d466c2`, from a fresh `git clone` and, for Compose, after removing the stack's volume.

| Check                                                                    | Result                                                                                                                                                                          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                         | exit 0, no ignored-build warnings                                                                                                                                               |
| `pnpm check`                                                             | exit 0; format clean; 27/27 tasks, 0 cached, 7.4 s. Unit tests: core 84, api 21, contracts 7, db 7, worker 3, tsconfig 3, eslint-config 3, web 1 (129)                          |
| `pnpm test:integration`                                                  | exit 0; db 25, api 8 (33), against Postgres 18.7 and Redis 8.12.0 from Compose                                                                                                  |
| `docker compose down --volumes`, then `docker compose up --build --wait` | exit 0; postgres, redis, api, worker, web healthy; migrate exited 0 after applying `20261127125107_init` and seeding                                                            |
| Seed                                                                     | `created: [doc-invoice-001, doc-lease-001, doc-report-001]`; `GET /documents` shows 3 documents, each `queued` on version 1; Postgres shows 3 runs `queued`, trigger `seed`     |
| Seed again (`docker compose run --rm migrate`)                           | `created: []`, all three skipped; still 3 documents and 3 runs                                                                                                                  |
| `GET /readyz`                                                            | `{"status":"ok","checks":{"postgres":"ok","redis":"ok"}}`                                                                                                                       |
| Upload `invoice-001.v2.pdf` as version 2                                 | `201` in 26 ms, `Location: /documents/<id>/versions/2`; version 2 `queued`, version 1 `superseded` and still readable; one job in Redis, id = the new run id                    |
| Upload a non-PDF                                                         | `415` problem, code `NOT_A_PDF`                                                                                                                                                 |
| GitHub Actions                                                           | run `46005587069` on `2d466c2`: all three jobs passed (format/lint/typecheck/test/build; integration tests on Postgres and Redis; image build, stack health and the seed check) |

Seeded runs stay `queued` until the worker's reconciler exists (Step 2). Port 3000 is still taken on the verification machine, so the stack ran with `WEB_HOST_PORT=3010`.

## Step 0 verification

Run on 2026-11-27 against commit `bd8050d`, from a fresh `git clone` (no `node_modules`, build output, generated Prisma client or `.env`), macOS arm64, Docker 29.5.3, Compose 5.1.4.

| Check                                      | Result                                                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`           | exit 0                                                                                                                                 |
| `pnpm turbo run build lint typecheck test` | exit 0, 27/27 tasks, 0 cached, 6.7 s. Tests: core 3, contracts 2, db 1, api 4, worker 3, web 1, tsconfig 3, eslint-config 3 (20 total) |
| Same command again                         | every task replayed from cache ("FULL TURBO"); editing a shared tsconfig changes downstream task hashes                                |
| `pnpm format:check`                        | exit 0                                                                                                                                 |
| `docker compose up --build --wait`         | exit 0; postgres, redis, api, worker, web healthy; migrate exited 0 ("No pending migrations to apply")                                 |
| Endpoints                                  | api `/healthz` and `/readyz` 200, web `/healthz` 200, web `/` renders                                                                  |
| `docker compose restart api worker web`    | both Node services log SIGTERM, drain and exit within milliseconds, return to healthy                                                  |
| Redis configuration                        | `save ""`, `appendonly no`, `maxmemory-policy noeviction`                                                                              |
| Containers                                 | run as the non-root `node` user                                                                                                        |
| GitHub Actions                             | **not run**: the repository has no remote yet                                                                                          |

Notes:

- Port 3000 was already in use on the verification machine by another process, so the run used `WEB_HOST_PORT=3010`. The default stays 3000.
- Image sizes: api 272 MB, worker 265 MB, web 287 MB, migrate 589 MB (Prisma CLI and engines). Slimming the migrate image is a later clean-up.
- Prisma's install script warns on Node 26 (used on the dev machine); images and CI use Node 24 (ADR 0002).
