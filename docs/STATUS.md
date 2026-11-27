# Status

Living record of what is done, what is next and what is open. Updated at the end of every step.
Deadline (BRIEF.md): **Sat 28 Nov 2026, 23:59 UTC**.

Last updated: 2026-11-27, end of Step 0.

## Done

### Step 0: design and foundation

- `docs/DESIGN.md`: goals, architecture, data model, run state machine, Redis/Postgres consistency, API contract, evidence and carry-over algorithms, failure-mode table, testing strategy, scale-up.
- `docs/adr/`: 14 decision records, including where the design departs from the initial plan (DESIGN section 12).
- `AGENTS.md` (operating manual) and `CLAUDE.md` (imports it).
- Monorepo: pnpm 10 workspaces + Turborepo 2.11. `apps/api` (Fastify: health, readiness, request ids, graceful shutdown), `apps/worker` (health endpoint, graceful shutdown), `apps/web` (Next.js 16, standalone output, health route), `packages/core`, `packages/contracts`, `packages/db` (Prisma 7 with the pg adapter, no models yet), shared `tsconfig` and `eslint-config` with import-boundary rules.
- Turbo pipeline: `generate` (Prisma) before `build`/`typecheck`/`lint`/`test`; upstream `^build` dependencies; web lint/typecheck after its own build; shared config files in `globalDependencies`.
- Docker: `docker/node-service.Dockerfile` (api, worker, migrate; turbo prune, cached pnpm install, `pnpm deploy --prod`, non-root), `docker/web.Dockerfile` (Next standalone). `docker-compose.yml` with health checks and dependency ordering; Redis without persistence.
- CI: `.github/workflows/ci.yml` (format, lint, typecheck, test, build; image build and stack smoke test).

Verification results: see "Step 0 verification" below.

## Next

| Step | Scope                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Data model and migration (incl. partial indexes), `core` field catalogue, normalisers, evidence locator and validator (unit tests first), fixture seed, API upload/read                                                               |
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

## Open questions

None at the moment.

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
