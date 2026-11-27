# Extraction review

PDFs go in, Claude extracts typed values, and a reviewer checks every value against the exact passage it came from. When a revised PDF arrives, reviews carry over for the values whose evidence did not change, and only the changed values go back to the reviewer.

![The revised invoice: exactly the two changed values are pending, each beside its previous value and review; the rest carried over](docs/screenshots/detail-after-v2.png)

| Documents, ordered by what needs attention       | A gap is shown with its reason, never guessed |
| ------------------------------------------------ | --------------------------------------------- |
| ![Document list](docs/screenshots/documents.png) | ![A gap](docs/screenshots/gap.png)            |

Depth lives elsewhere: [design](docs/DESIGN.md), [decision records](docs/adr/README.md), [deployment](docs/DEPLOY.md), [status and verification](docs/STATUS.md), the API reference at `http://localhost:3001/docs` (OpenAPI 3.1 at `/openapi.json`), and the [operating manual for contributors](AGENTS.md).

## Run it

```bash
cp .env.example .env    # then set ANTHROPIC_API_KEY in .env
docker compose up --build
```

Open <http://localhost:3000>. Migrations run and version 1 of the three fixtures is seeded and extracted on the first start.

Without `ANTHROPIC_API_KEY`, everything still starts: extraction runs fail visibly with `llm_not_configured`. Set the key, run `docker compose up -d worker` to recreate the worker with it, and the Retry button extracts them. The worker's readiness report says whether a key is configured, never what it is.

**What to click first:**

1. Open **Invoice — Meridian Office Supplies**. The page leads with "5 need review".
2. Click a quote: its passage is highlighted in the document text. Approve a few values, and correct one (for example the vendor's casing).
3. Click **Upload new version** and choose `fixtures/documents/invoice-001.v2.pdf`. In a few seconds the page reads "2 need review: 2 changed": the due date and the total, each beside its version 1 value and review. The rest carried over, your correction included.
4. Switch to **Version 1**: still there, read-only, with its reviews. The **Market report** shows a gap (median household income is not in the document).

**Measured from a fresh clone** of this repository on 2026-11-27, on an Apple Silicon laptop with a warm pnpm store and Docker build cache, and on a GitHub Actions runner with no cache:

| Step                                                    | Laptop, warm caches | CI runner, cold |
| ------------------------------------------------------- | ------------------- | --------------- |
| `pnpm install --frozen-lockfile`                        | 3 s                 | 16 s            |
| `pnpm check` (27 tasks, nothing cached; 291 unit tests) | 11 s                | 78 s            |
| `docker compose up --build --wait` (build and start)    | 6 s                 | 171 s + 21 s    |
| Seeded documents extracted, after the stack is healthy  | 4 s (Claude)        | 4 s (fake LLM)  |
| A single upload, from the click to values on screen     | about 4 s (Claude)  |                 |

**Development**, with Node 24 and pnpm 10 (`corepack enable`):

```bash
pnpm install
pnpm check                                   # format, lint, typecheck, unit tests, build
docker compose up -d postgres redis && pnpm test:integration   # real Postgres and Redis
pnpm e2e                                     # Playwright on its own stack with the fake LLM
pnpm chaos                                   # restarts, kills, FLUSHALL, revisions mid-run
```

The first `pnpm e2e` needs a browser: `pnpm --filter @lomi/web exec playwright install chromium`.

## How the monorepo is laid out

pnpm workspaces and Turborepo. `turbo.json` wires `generate` (Prisma client) before `build`, `typecheck`, `lint` and `test`, with caching; `pnpm check` runs the whole pipeline, as CI does.

| Package              | What it is                                                                     | May import                |
| -------------------- | ------------------------------------------------------------------------------ | ------------------------- |
| `apps/api`           | Fastify HTTP API: validate, call a service, map the result.                    | `core`, `contracts`, `db` |
| `apps/worker`        | BullMQ consumer, reconciler, PDF parsing, the Claude call.                     | `core`, `contracts`, `db` |
| `apps/web`           | Next.js review UI; reaches the API only through its own `/api` proxy.          | `contracts`               |
| `packages/core`      | Pure domain logic: fields, normalisation, evidence checks, carry-over. No I/O. | nothing                   |
| `packages/contracts` | Zod schemas for every HTTP request and response and the job payload.           | `core`                    |
| `packages/db`        | Prisma schema, migrations, seed, and the guarded writes (claims, commits).     | `core`                    |

Why this split: the rules most likely to be wrong (evidence, carry-over, normalisation) live in `core`, where they are unit- and property-tested without a database. The web app shares only the contracts with the API, so it cannot reach into the database or the domain. ESLint enforces these boundaries. The zod contracts are the single source for validation in the API, parsing in the browser, and the generated OpenAPI document. ([ADR 0001](docs/adr/0001-monorepo-layout-and-package-boundaries.md))

## The schema, and why

```
document ─┬─ document_version (number, PDF, parsed_text written once)
          │     ├─ extraction_run (queued → extracting → extracted | failed | superseded)
          │     │     └─ extraction_attempt (one per claim: prompt, raw response, tokens, outcome)
          │     └─ extracted_value (one per field per version: value + quote + offsets, or a gap)
          │           ├─ previous_value_id → the value it was compared with in the baseline version
          │           └─ review (append-only: approve | correct, reviewer | carried_over)
          │                 └─ carried_from_review_id → the review it copies
          └─ latest_version_number (atomic counter: uploads serialise here)
```

- **A version is the unit of truth.** Its PDF and parsed text never change, so evidence offsets for version N stay valid after N+1 exists.
- **A run is the unit of work, and the outbox.** A `queued` run row is the durable intent to extract; Redis only carries a copy of it. A retry creates a new run, so failures stay as history.
- **An attempt is the unit of execution.** Each claim gets an attempt row whose id is the fencing token, with the prompt, raw response and outcome stored, so every model call is debuggable.
- **Values are written once; reviews live beside them.** A correction never overwrites the extraction: the effective value is the latest review's (by `review.sequence`), and the extracted value and quote stay. A carried-over review is a new row pointing at the one it copies, so provenance is a chain of rows, not a flag.
- **Invariants are enforced by Postgres, not only by code**: at most one active and one successful run per version (partial unique indexes), one value per field per version, a found value always has its evidence, values and reviews cannot be updated or deleted (triggers), and two reviews of a value cannot be based on the same state. ([DESIGN section 3](docs/DESIGN.md#3-data-model), [ADR 0015](docs/adr/0015-database-enforced-invariants.md))

## How extraction is coordinated: Redis and Postgres

**Postgres holds everything that must survive**: runs and their status, attempts and their logs, the retry budget and the time of the next retry, values and reviews. **Redis holds only `{ runId }` jobs**, with `jobId = runId`, and runs without persistence on purpose: every Redis restart is a `FLUSHALL` the system survives.

1. **Upload**: one transaction writes the document, version, PDF and a `queued` run, and the API answers. Only then does it try to enqueue the job, with a short timeout; if Redis is down, the upload still succeeds.
2. **Reconciler**: every worker, on start and every 10 s, re-adds jobs for runs that are `queued`, or `extracting` with an expired lease. Redis loss, a lost enqueue, or a dead worker all end here, and duplicates are harmless because the job id is the run id.
3. **Claim**: a worker takes a run with a guarded update, gets a 30 s lease renewed by a heartbeat, and records an attempt whose id becomes the fencing token. Every later write must match it.
4. **Commit**: values, the final status, the attempt log and the carry-over of reviews go in one transaction, fenced. A worker that lost its lease or whose run was superseded commits nothing.
5. **Failures are states**: errors are classified as retryable (rate limits, timeouts, overload) with backoff stored in Postgres, or permanent (no key, bad PDF, refusal), which fail the run with a visible reason and a Retry button.

| When this happens                   | The result                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `docker compose restart` mid-run    | The worker releases its lease on shutdown; the run is re-queued and completes.           |
| The worker is killed (SIGKILL)      | The lease expires, the reconciler re-adds the run, and the next attempt completes it.    |
| Redis `FLUSHALL`, then a restart    | Nothing is lost: Postgres is untouched and the reconciler rebuilds the queue.            |
| Redis down during an upload         | The upload succeeds; extraction starts when Redis returns.                               |
| The same version is extracted twice | One set of values: the claim, the fencing token and the unique indexes allow one commit. |
| The model invents a quote           | A gap (`quote_not_in_text`), with the rejected quote visible to the reviewer.            |

The chaos script reproduces the first four on the real stack, plus revisions arriving mid-run; CI runs it on every push. ([DESIGN sections 4, 5 and 9](docs/DESIGN.md), ADRs [0003](docs/adr/0003-postgres-is-the-system-of-record-redis-is-disposable.md), [0004](docs/adr/0004-run-row-is-the-outbox-reconciler-re-enqueues.md), [0005](docs/adr/0005-leases-with-fencing-tokens.md))

## The open decisions, and what we chose

| The brief left open                              | Our choice                                                                                                                                                                                                           | Why                                                                                                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A correction replaces the value, or annotates it | Annotation: append-only reviews beside an immutable extraction ([0007](docs/adr/0007-reviews-are-append-only-records-beside-values.md))                                                                              | We can always say what the model read, from which passage, and what a human decided, in order.                                                   |
| What "unchanged" means between versions          | Equal canonical extracted values, and the old quote still present anywhere in the new text ([0008](docs/adr/0008-carry-over-rule.md))                                                                                | Survives text moving and reflowing, and a differently chosen quote; property-tested. On the fixture, exactly the due date and total change.      |
| A new version while the previous one extracts    | Supersede: the new version is current at once and the older run is cancelled ([0009](docs/adr/0009-supersede-older-runs-when-a-new-version-arrives.md))                                                              | The carry-over baseline is fixed before the new run starts, whatever finishes first, and no model call is spent on a version nobody will review. |
| Store parsed text, or re-parse                   | Store it once per version, write-once ([0010](docs/adr/0010-parse-in-the-worker-store-text-once.md))                                                                                                                 | Evidence for version N is always checked and shown against N's own text; a parser upgrade cannot move old offsets.                               |
| How evidence is validated                        | The quote must occur verbatim in the parsed text (whitespace-normalised only), and the raw value inside the quote; our code normalises values ([0006](docs/adr/0006-evidence-quote-and-raw-verbatim-checks.md))      | Two verbatim checks mean the model cannot introduce a value that is not literally in the document.                                               |
| Poll, stream or refresh                          | Poll every 2 s, only while something is queued or extracting ([0012](docs/adr/0012-ui-polls-while-work-is-active.md))                                                                                                | Extraction takes seconds and reviewers are few: no connection state, and the UI reads the same Postgres state as everything else.                |
| LLM and model                                    | Claude Sonnet 5.5 at low effort, with structured output ([0016](docs/adr/0016-default-model-claude-sonnet-5-5.md))                                                                                                   | Measured on the fixtures: matched Opus 5.5 on every field at half the cost; Haiku 5.5 lost three fields to non-verbatim quotes.                  |
| Two reviewers, or a double click                 | Optimistic concurrency on the review sequence; an identical repeat is a replay ([0017](docs/adr/0017-review-optimistic-concurrency-and-replay.md))                                                                   | A stale decision is never applied over a newer one, and a double click writes one row.                                                           |
| Libraries                                        | Fastify, Prisma, BullMQ, unpdf, Next.js, TanStack Query, Tailwind ([0002](docs/adr/0002-toolchain-and-version-pins.md), [0013](docs/adr/0013-pdf-text-extraction-with-unpdf.md), [0019](docs/adr/0019-review-ui.md)) | Each pinned exactly and checked against its current documentation.                                                                               |
| A public demo                                    | Per-IP rate limits, a daily cap on model calls, TLS through Caddy ([0020](docs/adr/0020-abuse-protection-for-a-public-demo.md))                                                                                      | Uploads spend someone's LLM budget; each limit fails visibly.                                                                                    |

## What was cut, and what comes next

Cut on purpose, each because it does not change the core problem: authentication and reviewer identity, OCR for scanned PDFs, multi-page chunking with page numbers in evidence, document types defined as data rather than code, streaming updates, object storage for PDFs.

Next, in order: reviewer identity on every review (a `reviewed_by` column and auth in front); metrics, with the correction rate per field as the model-quality signal; filters and pagination on the list; a Message Batches path for re-extraction sweeps. Known small limit: at 1024 px the invoice's long dashed lines wrap in the text panel.

## At 10,000 documents

- PDFs move to object storage keyed by SHA-256; Postgres keeps metadata. Old attempts' raw responses move to cold storage.
- One reconciler leader (a Postgres advisory lock) scans an index on `(status, lease_expires_at)`, instead of every worker scanning.
- Queue concurrency and a rate limiter sized to the Anthropic limits; the Message Batches API for backfills; prompt caching once the prompt is long enough to qualify.
- The list gets keyset pagination and filters; progress counts are stored per version instead of computed per request; polled endpoints get ETags.
- Rate-limit counters move to a shared store once the API runs more than one instance; per-tenant quotas replace the single daily cap.
- Auth, audit export, tracing across API, queue and worker, and PgBouncer.

([DESIGN section 11](docs/DESIGN.md#11-what-changes-at-10000-documents))
