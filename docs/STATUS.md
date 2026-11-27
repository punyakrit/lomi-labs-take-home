# Status

Living record of what is done, what is next and what is open. Updated at the end of every step.
Deadline (BRIEF.md): **Sat 28 Nov 2026, 23:59 UTC**.

Last updated: 2026-11-27, end of Step 5. Everything in BRIEF.md is built and verified; the live deployment (Step 6) waits for the owner to choose a host.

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

### Step 2: worker, extraction and every failure mode

- **Worker** (`apps/worker`): BullMQ consumer of `{ runId }` jobs; guarded claim, lease with heartbeat (aborts the model call when the lease is lost or the run superseded), fenced commit; reconciler on start and every 10 s, honouring `retry_at`; finished jobs removed; graceful shutdown waits a grace period, then cancels and releases leases without spending an attempt.
- **Retries**: budget of 3 counted in Postgres; exponential backoff stored as `extraction_run.retry_at` (new migration) and applied with `moveToDelayed` + `DelayedError`.
- **Parsing**: unpdf inside the run, `parsed_text` written once; `pdf_unreadable` and `no_text` fail permanently with a clear message. A test asserts the parser output equals the stored fixture text byte for byte, and that the bundled pdf.js has no code-evaluation path.
- **Model port** in `packages/core` with the prompt (document as delimited data; status, raw and quote per field; never normalise), per-type output schema and failure taxonomy. Anthropic adapter (`messages.create` + `output_config.format`, `stop_reason` checked before parsing) and a deterministic fake (golden answers, scripted steps, latency, fail-once marker) selected only by `LLM_PROVIDER=fake`. No key: runs fail with `llm_not_configured`, visible and retryable.
- **Attempt log** per attempt: prompt, raw response, model, stop reason, tokens, latency, outcome, error. Document text is logged only at debug level.
- **API**: `POST /documents/:id/retry` (202, or 409 `RUN_NOT_RETRYABLE`; a double click creates one run); runs expose attempts, failure, last error, `retryAt`, `retryable` and the attempt log.
- **Golden file** (`apps/worker/src/eval/golden.json`), proven against the parsed text by a test.
- **Model comparison** and **ADR 0016**: default `claude-sonnet-5-5`, effort `low`.
- **Chaos**: `scripts/chaos/run.ts` and the `docker-compose.fake-llm.yml` overlay; CI runs it, and the stack smoke test checks the seeded documents end extracted.

### Step 3: re-extraction, carry-over, reviews, progress, OpenAPI

- **Carry-over** (ADR 0008): the rule is a pure function in `packages/core` (`decideCarryOver`), tested on the real invoice v1/v2 text and with fast-check properties (text inserted, removed or reflowed around unchanged evidence; any equivalent quote; evidence removed). Mutating the rule (quote against quote, or no evidence check) makes the properties fail. `packages/db` runs it inside the fenced commit: baseline = newest older version with an extracted run; every value gets `comparison` and `previous_value_id`; effective reviews of unchanged values are copied as `carried_over` rows linked to their source; gaps never carry over; corrections carry over. The commit returns a summary the worker logs (baseline version, comparison counts, reviews carried).
- **Reviews** (ADR 0007, ADR 0017): `POST /values/:id/review` with `approve` or `correct` (canonical value validated by field type, optional note) and a required `expectedSequence`. Append-only; `201`, or `200` for a replay (identical review based on the same state, no new row); `400` for an invalid correction; `409 VERSION_NOT_CURRENT` for older versions; `409 REVIEW_CONFLICT` with the value as it is now for a stale request. The value row is locked and the document row share-locked, so a review and an upload of a newer version serialise. New migration: `review.based_on_sequence` with a unique index per value and a CHECK.
- **Progress**: `GET /documents/:id/progress` (pending, approved, corrected, carried over, total, for the current version). Values carry their effective review and the previous version's value and review; `GET /documents/:id/versions/:number` keeps every earlier version, its values and reviews readable.
- **OpenAPI 3.1** (ADR 0018): generated from the zod contracts, validated against the official schema in a test, served at `/openapi.json` and through Swagger UI at `/docs` with local assets. The API refuses to register a route the document does not describe.
- **Tests**: 232 unit tests and 106 integration tests. New: carry-over and correction rules (core), carry-over in the commit, reviews, concurrency, replay and progress (db), re-extraction of the fixture PDFs through the worker, the review flow over HTTP (api), two chaos scenarios with revisions during extraction.

Bug found by a database constraint and fixed: carried-over approvals stored `corrected_value` as JSON `null` instead of SQL `NULL`; `review_correction_has_value_check` rejected the commit in the first test run.

### Step 4: the review UI

- **Documents list** ordered by attention (failed, needs review, in progress, done) under a one-line summary; status, current version, review progress, failure reason with Retry, upload of a document or a new version. Phones get a stacked list.
- **Document page** led by one sentence ("2 need review: 2 changed"), values in attention order (changed, pending, gaps, then approved, corrected, carried over), each beside its quote. A quote highlights and scrolls to its passage in the parsed text at the stored offsets, and passages are underlined in their value's state colour. Changed values show the previous value and review side by side; gaps show reason, note and rejected quote; corrections show the extraction under the effective value; carried-over values are marked and quieter. Earlier versions are read-only history.
- **Review actions**: Approve and Correct, with an input per field type validated by the API's own rule and the canonical form shown before saving. `REVIEW_CONFLICT` and `VERSION_NOT_CURRENT` refresh the row or page, explain what changed and keep the reviewer's draft. The page pins the version it opened and announces a newer one.
- **Live status**: polling every 2 s only while something is queued or extracting; status changes in an `aria-live` region; fixed-size status areas, so nothing shifts.
- **Proxy** (`/api/*`, ADR 0014): runtime `API_URL`, streamed bodies, header allowlist, encoded path segments, `502 API_UNAVAILABLE`.
- **Design** (DESIGN section 13, ADR 0019): neutral greys, colour only for states (every text pair at least 5.7:1), IBM Plex Sans and Mono, Tailwind CSS 4.3.5, TanStack Query 5.108.4, Radix Dialog 1.3.1.
- **Tests**: 48 web unit and component tests (attention order, formatting, correction input, highlighting, client, proxy, value states, correction form per type, conflict and version handling, page order, pinned version, list states); a Playwright test against the Compose stack with the fake LLM, with axe WCAG 2.1 AA checks, in CI; screenshots in `docs/screenshots/`.

Found and fixed while verifying: the carried-over sentence lowercased corrected values; a visually hidden table header widened the page on phones; the "Change decision" button's accessible name did not contain its visible text (axe, WCAG 2.5.3); a gap whose model note only repeated the reason showed it twice.

### Step 5: README, production readiness, final review

- **README** rewritten for an engineer joining: how to run it and what to click first, measured times from a fresh clone, layout, schema, the Redis/Postgres line, the open decisions, what was cut, and what changes at 10,000 documents; screenshots at the top; depth linked, not repeated.
- **Production overlay** (`docker-compose.prod.yml`) for one 4 GB VM: Caddy 2.11.9 for TLS as the only public listener, no host ports for the API, Postgres or Redis, memory limits, Node heap caps, log rotation, restart policies, required secrets. `docs/DEPLOY.md` covers deploying, checking, operating, abuse protection and resetting the demo data.
- **Abuse protection** (ADR 0020): per-IP rate limits on uploads (shared with new versions and retries) and on reviews, `429 RATE_LIMITED` with `Retry-After`; the client address trusted only from named proxies; a daily cap on LLM calls reserved atomically in Postgres, failing visibly with `llm_daily_limit`; the worker's readiness report shows the cap and today's count.
- **Final review**, fixed in small commits:
  - a race where a retry and an upload of a newer version could leave a queued run on the replaced version (a deterministic test now holds the upload open);
  - the web proxy swallowed API failures without a log line, and reported a timeout as an outage;
  - a value supplied for a gap was not labelled as the reviewer's (ADR 0007);
  - polling decisions had no test;
  - dead code (`isDocumentType`) and core exports nobody used;
  - comments that described the build order instead of the code;
  - DESIGN sections 6, 9, 10 and 11 out of date;
  - a high-severity advisory in a transitive Prisma dependency (overridden to the patched release; `pnpm audit` clean);
  - DEPLOY.md commands that only worked in bash.

## Next

| Step | Scope                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| 6    | Deployment behind HTTPS with the same Compose file and `docker-compose.prod.yml` (host chosen by the owner) |

## Decisions from review (2026-11-27)

- DESIGN section 12 changes approved.
- No default model until Step 2 measures Haiku 5.5, Sonnet 5.5 and Opus 5.5 on the fixtures (accuracy, gaps, latency, tokens, cost from the official pricing page). Refusal fallback only if the docs confirm it works with structured output. Any price or ratio in the docs must cite the pricing page and the date checked.
- The owner adds `ANTHROPIC_API_KEY` to `.env` before Step 2; it is never read or printed here.
- Repository: private `punyakrit/lomi-labs-take-home`, public at submission.
- A live deployment is in scope as the last step.

## Deviations in Step 5

- **The overlay adds Caddy.** A plain VM needs TLS termination, and Caddy is also what makes the client address trustworthy for rate limits. The web app is the only application it routes to.
- **`TRUSTED_PROXIES` instead of a hop count.** Fastify 5.12 rejects hop-count trust because a direct client can spoof the header; trust is by proxy address.
- **A shared in-memory rate-limit store.** The plugin's own memory store keeps one store per route, so uploads, versions and retries would not share a budget; Redis stays jobs-only.
- **`effect` overridden to 3.22.1** for a ReDoS advisory in Prisma's config loader, after verifying generate, migrate deploy and migrate diff with it.

## Left as is, with reasons

- **No authentication or reviewer identity**: a non-goal in the brief. Next step: a `reviewed_by` column and auth in front.
- **Rate-limit counters live in the API's memory**: they reset on restart and count per instance. One instance serves the demo, and Redis must hold only jobs; a shared store comes with a second instance.
- **No Content-Security-Policy header**: Next.js injects inline scripts, so a strict CSP needs per-request nonces and dynamic rendering of every page. Caddy sets HSTS, `nosniff` and a referrer policy.
- **Document data is fetched in the browser, not rendered on the server**: one data path for polling and cache updates (ADR 0019), at the cost of a brief loading state.
- **At 1024 px the invoice's long dashed lines wrap** in the text panel (browsers may break after a hyphen); from 1280 px they fit.
- **BullMQ 6.7.10 pulls in the deprecated `node-abort-controller`**: a warning, not a vulnerability; it goes when BullMQ drops it.
- **Prisma stays on 7.10.1**: 8.0 is a release candidate. The `effect` override comes out when a Prisma release depends on the patched version.
- **The golden file fixes one acceptable quote per field.** The real model sometimes quotes a longer verbatim passage, for example 7 of 16 fields on the clean-clone run. Values matched 16/16, and every quote was verified verbatim at its offsets. The evidence rule accepts any verbatim passage, so quote wording is not scored.
- **The end-to-end test changes seeded data**, so it needs a freshly seeded stack; `pnpm e2e` creates one, and CI runs it on the stack it just started.

## Deviations in Step 4

- **Contract additions**: list items carry the current run's `failure`, so the list can show why a document failed beside its Retry; `API_UNAVAILABLE` for the proxy's 502; the contracts re-export core's pure `validateCorrection`, so the browser validates corrections with the API's rule while importing only `@lomi/contracts` (ADR 0019).
- **The page pins its version.** A newer version is announced with a button to switch, instead of replacing the values under the reviewer; drafts are kept per field and survive the switch.
- **Corrections accept what people type** ("$6,126.45", "4.2 %", "1,024") and show the canonical form before saving; the API still receives canonical values only.
- **Gap actions are named for what they do**: "Confirm not stated" (approve) and "Enter value" (correct).
- **Additions**: axe WCAG 2.1 AA checks in the end-to-end test, a phone layout for the list, keyboard focus checked on screen, and `pnpm e2e` (own Compose project and ports) for local runs. Screenshots are rewritten only with `--screenshots`, so ordinary runs leave the committed images alone.
- **Next.js 16 `next dev` writes an `AGENTS.md` into the app**; disabled with `agentRules: false`, since the repository already has one.
- **Known limit**: at 1024 px the invoice's long dashed separator lines wrap inside the text panel (browsers may break after a hyphen); from 1280 px they fit.

## Deviations in Step 3

- **`expectedSequence` is required** in the review body (null for an unreviewed value), so every review states what it was based on; a missing field is a `400`, not an implicit "latest".
- **Replay answers `200`, not `201`**, with the same body, so a client can tell a double submit from a new review; no idempotency-key header is needed (ADR 0017).
- **Corrections are sent in canonical form** (`yyyy-mm-dd`, plain decimals, `{ amount, currency }`), not as written in a document; the UI will offer typed inputs.
- **Progress counts stored values**: while a new version is queued or extracting, all counts are zero and `status` says why, rather than reporting fields not yet produced as pending.
- **Additions**: the database backstop for stale reviews (unique `(value_id, based_on_sequence)`), the document share lock that freezes the carry-over baseline, the undocumented-route guard, OpenAPI validation against the official schema, and a chaos scenario that kills the worker during a revision.
- **Process note**: ADR 0016 was missing from the ADR index since Step 2; added.

## Deviations in Step 2

- **Default model**: Claude Sonnet 5.5, not the cheapest. Haiku 5.5 turned 3 of 63 fields into gaps (non-verbatim quotes, all caught by validation); Sonnet 5.5 matched Opus 5.5's 63/63 at half the cost (ADR 0016).
- **Refusal fallback left out**: the refusals-and-fallback page does not say it works with structured output, and Haiku 5.5 has none (ADR 0011).
- **`messages.create` instead of `messages.parse`**: `parse` throws on refusal or truncation before the response can be logged.
- **Backoff stored in Postgres** (`retry_at`, a new migration) rather than BullMQ attempts, so the timing and the budget both survive a Redis flush. A shutdown release does not spend an attempt.
- **No `isEvalSupported`**: the option no longer exists in the bundled pdf.js and the bundle has no eval path; a test asserts it instead.
- **Additions**: a Redis-down-at-upload chaos scenario, and the chaos run as a CI job.

## Deviations from the Step 1 instructions

- **Partial unique indexes are declared in `schema.prisma`, not hand-written.** Prisma 7.10 supports them (preview `partialIndexes`), and an index that exists only in hand-written SQL is one that `prisma migrate diff` reports as to be dropped. Predicates are written in Postgres's canonical form; a test fails on any drift. CHECK constraints and triggers, which Prisma cannot express, are hand-written (ADR 0015).
- **Additions not asked for**: CHECK constraints and append-only triggers in the database, `review.sequence`, the `REPEATABLE READ` read snapshot, and a migrations-vs-schema drift test.

## Open questions

None at the moment.

## Step 5 verification

Run on 2026-11-27 from a fresh `git clone` of `b59b357` from GitHub, with the development stack stopped.

| Check                                                              | Result                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                   | exit 0; 679 packages, 3.2 s (warm pnpm store)                                                                                                                                                                                                                                                                                     |
| `pnpm check`                                                       | exit 0; 27/27 tasks, 0 cached, 11.1 s (turbo). Unit tests: core 138, web 52, api 40, worker 24, contracts 23, db 8, tsconfig 3, eslint-config 3 (291)                                                                                                                                                                             |
| `pnpm test:integration` (Postgres and Redis from Compose)          | exit 0; db 68, worker 26, api 19 (113)                                                                                                                                                                                                                                                                                            |
| `pnpm e2e` (own Compose project, fake LLM)                         | 3/3 Playwright tests passed with axe clean; 40 s including the stack                                                                                                                                                                                                                                                              |
| `pnpm chaos`                                                       | 7/7 scenarios passed (restart, kill, FLUSHALL, Redis down at upload, double retry, a new version mid-run, two revisions mid-run with the worker killed); 161 s                                                                                                                                                                    |
| `docker compose up --build --wait`, real model (Claude Sonnet 5.5) | exit 0 in 6 s (warm Docker cache); all three seeded documents extracted 4 s after the stack was healthy; 16/16 values match the golden file and 16/16 quotes are verbatim at their stored offsets; worker `/readyz` `{"provider":"anthropic","model":"claude-sonnet-5-5","configured":true,"dailyCallLimit":null,"callsToday":3}` |
| DEPLOY.md reset procedure (on that stack)                          | 4 documents truncated; the seed created the 3 fixtures again; all 3 extracted again; the daily call counter kept (7)                                                                                                                                                                                                              |
| Production overlay                                                 | `docker compose config` merges; created containers have the memory limits, no host ports, `unless-stopped`, json-file 10m × 3; missing `SITE_ADDRESS` or `POSTGRES_PASSWORD` stops Compose with a message; `caddy validate` accepts the Caddyfile                                                                                 |
| Cold timings (GitHub Actions run `46037808217`)                    | `pnpm install` 16 s, `pnpm check` 78 s, image build 171 s, stack start 21 s                                                                                                                                                                                                                                                       |
| `pnpm audit --prod`                                                | no known vulnerabilities                                                                                                                                                                                                                                                                                                          |
| GitHub Actions                                                     | run `46037808217` on `b59b357` (the reviewed code) and run `46038928553` on `0909a8a` (README and STATUS): all four jobs passed in both, including the Playwright test and the seven chaos scenarios                                                                                                                              |

## Step 4 verification

Run on 2026-11-27.

| Check                                                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                               | exit 0; 27/27 tasks, 0 cached. Unit tests: core 138, web 48, api 36, worker 22, contracts 22, db 8, tsconfig 3, eslint-config 3 (280)                                                                                                                                                                                                                                                                                                                                      |
| `pnpm test:integration`                                    | exit 0; db 63, worker 25, api 19 (107)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm e2e --screenshots` (fresh stack, fake LLM)           | 3/3 Playwright tests passed, axe found no WCAG 2.1 A/AA violations on the list, the invoice before and after version 2, version 1 and the market report                                                                                                                                                                                                                                                                                                                    |
| Real model through the UI (Claude Sonnet 5.5, local stack) | uploaded `invoice-001.pdf` as a new document; extracted in about 4 s ("5 need review"); approved invoice number, issue date and due date, corrected vendor name ("1 needs review"); uploaded `invoice-001.v2.pdf` through the dialog; extracted in about 4 s: "2 need review: 2 changed", due date (previous 2025-10-14, approved) and total amount (previous 5,230.29 USD, not reviewed) pending, the other three carried over with the correction intact; no page errors |
| Screens checked by eye                                     | list, detail after v2, gap, correction form open with a passage selected, 1024 px, 390 px phone list and detail, keyboard focus                                                                                                                                                                                                                                                                                                                                            |
| GitHub Actions                                             | run `46027408507` on `d32bd85`: all four jobs passed; the stack job ran the Playwright test (3/3 passed, axe clean) against the images it built                                                                                                                                                                                                                                                                                                                            |

Screenshots: `docs/screenshots/documents.png`, `docs/screenshots/detail-after-v2.png`, `docs/screenshots/gap.png`.

## Step 3 verification

Run on 2026-11-27 against commit `1f9ccf5`.

| Check                                                                                 | Result                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                                                          | exit 0; 27/27 tasks, 0 cached. Unit tests: core 138, api 36, worker 22, contracts 21, db 8, tsconfig 3, eslint-config 3, web 1 (232)                                                                                                                                                                          |
| `pnpm test:integration`                                                               | exit 0; db 63, worker 25, api 18 (106)                                                                                                                                                                                                                                                                        |
| `node scripts/chaos/run.ts`                                                           | 7/7 scenarios passed (5 from Step 2, 2 new); see the table below                                                                                                                                                                                                                                              |
| `docker compose up --build --wait`, real model                                        | exit 0; migrate applied `20261127200000_review_based_on_sequence`; worker `/readyz`: `{"provider":"anthropic","model":"claude-sonnet-5-5","configured":true}`                                                                                                                                                 |
| Reviews on the seeded invoice v1 (real model values)                                  | 3 approvals (`invoice_number`, `issue_date`, `due_date`) and 1 correction (`vendor_name` to `Meridian Office Supplies LLC`, note "legal name casing"), each `201`; progress `pending 1, approved 3, corrected 1`                                                                                              |
| Upload `fixtures/documents/invoice-001.v2.pdf` through `POST /documents/:id/versions` | `201`, `Location: /documents/<id>/versions/2`; extracted by `claude-sonnet-5-5` in about 4 s (1,517 input / 267 output tokens, 2,804 ms); progress `pending 2, carriedOver 3, total 5`                                                                                                                        |
| Version 2 values                                                                      | `due_date` changed, pending, previous `2025-10-14` with its approval; `total_amount` changed, pending, previous `5230.29 USD`, no review; `invoice_number`, `issue_date` unchanged, approvals carried over; `vendor_name` unchanged, correction carried over (effective value `Meridian Office Supplies LLC`) |
| Review a version 1 value after the upload                                             | `409 VERSION_NOT_CURRENT`                                                                                                                                                                                                                                                                                     |
| `/openapi.json`, `/docs/`                                                             | OpenAPI `3.1.0`, 10 paths, 19 component schemas; docs page `200 text/html`                                                                                                                                                                                                                                    |
| GitHub Actions                                                                        | run `46020025571` on `1f9ccf5`: all four jobs passed (format/lint/typecheck/test/build; integration tests; image build and stack smoke test; chaos scenarios including the two new ones)                                                                                                                      |

Chaos scenarios (fake LLM with 4 s latency):

| Scenario                                                                                         | Final state                                                                                                                                                          | Attempts (current run)                  | Result |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------ |
| compose restart                                                                                  | extracted, 5 values                                                                                                                                                  | released > succeeded                    | pass   |
| worker SIGKILL mid-run                                                                           | extracted, 5 values                                                                                                                                                  | lease_lost > succeeded                  | pass   |
| Redis FLUSHALL while extracting, then restart                                                    | extracted, 5 values                                                                                                                                                  | released > succeeded                    | pass   |
| Redis stopped during the upload                                                                  | extracted, 5 values                                                                                                                                                  | succeeded                               | pass   |
| double retry of a failed run                                                                     | extracted, 5 values                                                                                                                                                  | succeeded; retries answered 202 and 409 | pass   |
| new version uploaded while v1 extracts                                                           | v2 extracted with no baseline (all `new`); v1 superseded                                                                                                             | succeeded                               | pass   |
| v1 extracted and 3 values approved; v2 uploaded, v3 uploaded while v2 extracts, worker SIGKILLed | v3 extracted against v1: `invoice_number`, `issue_date` carried over, `due_date` pending (changed), others pending; v2 superseded; nothing left queued or extracting | lease_lost > succeeded                  | pass   |

## Step 2 verification

Run on 2026-11-27 against commit `4120c0b`.

| Check                                                                                | Result                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh clone: `pnpm install --frozen-lockfile`                                        | exit 0                                                                                                                                                                                                           |
| Fresh clone: `pnpm check`                                                            | exit 0; 27/27 tasks, 0 cached, 6.8 s. Unit tests: core 107, api 24, worker 22, contracts 7, db 7, tsconfig 3, eslint-config 3, web 1 (174)                                                                       |
| Fresh clone: `pnpm test:integration`                                                 | exit 0; db 44, worker 22, api 12 (78). The worker suite ran 3 more times with no flake (22/22 each, about 1.35 s)                                                                                                |
| `node scripts/chaos/run.ts`                                                          | 5/5 scenarios passed; see the table below                                                                                                                                                                        |
| `docker compose down --volumes`, then `docker compose up --build --wait`, real model | exit 0; all services healthy; worker `/readyz`: `{"provider":"anthropic","model":"claude-sonnet-5-5","configured":true}`                                                                                         |
| Seeded documents, real model                                                         | all 3 `extracted`; 16/16 fields match the golden file; `median_household_income` is a gap (`not_found`, "The document does not state a median household income for the market area."); 2.8 to 3.1 s per document |
| Model comparison                                                                     | see ADR 0016; total spend $0.2158                                                                                                                                                                                |
| GitHub Actions                                                                       | run `46010842154` on `4120c0b`: all four jobs passed (format/lint/typecheck/test/build; integration tests; image build and stack smoke test with the seed check; chaos scenarios)                                |

Chaos run (fake LLM, 4 s latency):

| Scenario                                      | Final status                              | Attempts                                                  | Result |
| --------------------------------------------- | ----------------------------------------- | --------------------------------------------------------- | ------ |
| compose restart                               | extracted, 5 values                       | released > succeeded                                      | pass   |
| worker SIGKILL mid-run                        | extracted, 5 values                       | lease_lost > succeeded                                    | pass   |
| Redis FLUSHALL while extracting, then restart | extracted, 5 values                       | released > succeeded                                      | pass   |
| Redis stopped during the upload               | extracted, 5 values                       | succeeded                                                 | pass   |
| double retry of a failed run                  | extracted, 5 values (gaps: not a fixture) | first run failed `llm_auth`; retries answered 202 and 409 | pass   |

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
