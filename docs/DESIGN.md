# Design: PDF extraction with evidence-checked human review

Status: implemented. Source of truth for requirements: [`BRIEF.md`](../BRIEF.md). Section 12 lists where the implementation departs from the initial plan.
Each significant choice has an ADR in [`docs/adr/`](adr/README.md); this document links to them instead of repeating the reasoning.

## 1. Context and goals

Clients send PDFs (invoices, leases, market reports). An LLM extracts a fixed set of fields per document type. A reviewer checks every value against the passage it came from and approves or corrects it. When a revised PDF arrives, reviews whose evidence did not change carry over; everything else goes back to the reviewer.

Goals, in priority order:

1. **Nothing a user can see is ever lost or duplicated.** Values, reviews and run outcomes live in Postgres. Restarts, killed containers, a Redis `FLUSHALL` and duplicate job delivery all converge to the same state.
2. **No unverified value reaches a reviewer.** Every value carries a quote that appears verbatim in the parsed text of its own version. Anything else is a gap with a reason.
3. **Reviewed work survives revisions.** A reviewer re-reviews exactly the values whose evidence changed.
4. **Uploads are instant.** The request path is one Postgres transaction. Parsing and the LLM call run in the worker.
5. **Every run is debuggable.** The prompt, raw response, model, token usage and outcome of every attempt are stored.

Non-goals (deliberately out of scope): authentication and reviewer identity, multi-tenancy, OCR for scanned PDFs, arbitrary/user-defined document types, editing field definitions, streaming updates to the UI, object storage for PDFs, horizontal autoscaling. Section 11 describes what changes when these matter.

## 2. Architecture

```mermaid
flowchart LR
  subgraph browser[Browser]
    UI[Review UI]
  end
  subgraph web["apps/web (Next.js App Router)"]
    Pages[Pages]
    Proxy["/api/* proxy route"]
  end
  subgraph api["apps/api (Fastify)"]
    Routes[Routes: validate + map] --> Services[Application services]
  end
  subgraph worker["apps/worker"]
    Processor[Job processor]
    Reconciler[Reconciler]
    Parser[PDF parser: unpdf]
    LLM[LLM adapter: Anthropic]
  end
  PG[("Postgres: system of record")]
  R[("Redis: BullMQ dispatch only")]
  Claude[[Anthropic Messages API]]

  UI --> Pages
  UI -- "poll every 2 s while active" --> Proxy --> Routes
  Services -- "one transaction" --> PG
  Services -. "add(jobId = runId), best effort" .-> R
  R -- job --> Processor
  Reconciler -- "find queued / expired-lease runs" --> PG
  Reconciler -. "re-add(jobId = runId)" .-> R
  Processor -- "claim / heartbeat / fenced commit" --> PG
  Processor --> Parser
  Processor --> LLM --> Claude
```

| Unit                                          | Responsibility                                                                                                                                                                            | Depends on                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `apps/api`                                    | HTTP API. Routes validate input with zod and map results to HTTP; application services own the transactions.                                                                              | `contracts`, `core`, `db`, BullMQ (producer)            |
| `apps/worker`                                 | Claims runs, parses PDFs, calls the LLM, validates evidence, commits results; reconciles Postgres with the queue. Exposes `/healthz`.                                                     | `contracts`, `core`, `db`, BullMQ, unpdf, Anthropic SDK |
| `apps/web`                                    | Review UI. Talks to the API only, through a same-origin proxy route ([ADR 0014](adr/0014-web-talks-to-api-through-same-origin-proxy.md)).                                                 | `contracts`                                             |
| `packages/core`                               | Pure domain logic, no I/O: field catalogue, value normalisation, evidence location and validation, carry-over decision, run transition rules, prompt and response schema, error taxonomy. | zod                                                     |
| `packages/contracts`                          | Zod schemas and types for HTTP requests/responses and the queue job payload. The only package `web` imports.                                                                              | zod                                                     |
| `packages/db`                                 | Prisma schema, migrations, client factory, seed, and the guarded data-access functions (claim, heartbeat, fenced commit, supersede, reconcile scan) that enforce database invariants.     | Prisma 7, `core`                                        |
| `packages/tsconfig`, `packages/eslint-config` | Shared strict TypeScript presets and ESLint flat configs, including import-boundary rules.                                                                                                | n/a                                                     |

Boundary rules are enforced by lint: `core` and `contracts` cannot import I/O libraries or other workspace packages except `core` from `contracts`; `web` can import only `contracts` ([ADR 0001](adr/0001-monorepo-layout-and-package-boundaries.md)).

## 3. Data model

```mermaid
erDiagram
  DOCUMENT ||--o{ DOCUMENT_VERSION : "has versions"
  DOCUMENT_VERSION ||--|| VERSION_FILE : "original PDF"
  DOCUMENT_VERSION ||--o{ EXTRACTION_RUN : "extracted by"
  EXTRACTION_RUN ||--o{ EXTRACTION_ATTEMPT : "claimed as"
  EXTRACTION_RUN ||--o{ EXTRACTED_VALUE : "produces"
  EXTRACTED_VALUE ||--o{ REVIEW : "reviewed by"
  EXTRACTED_VALUE |o--o| EXTRACTED_VALUE : "previous (baseline)"
  REVIEW |o--o| REVIEW : "carried from"

  DOCUMENT {
    uuid id PK
    text external_ref UK "fixture id, for idempotent seeding"
    enum type "invoice | lease | market_report"
    text title
    int latest_version_number "atomic counter, serialises uploads"
  }
  DOCUMENT_VERSION {
    uuid id PK
    uuid document_id FK
    int number "unique per document"
    text file_name
    text sha256
    text parsed_text "write-once, set by the first run that parses"
    text parser "e.g. unpdf@2.2.3"
  }
  VERSION_FILE {
    uuid version_id PK
    bytea bytes
  }
  EXTRACTION_RUN {
    uuid id PK "also the BullMQ job id"
    uuid version_id FK
    enum status "queued | extracting | extracted | failed | superseded"
    enum trigger "upload | seed | retry"
    int attempt_count
    int max_attempts
    uuid current_attempt_id "fencing token"
    timestamptz lease_expires_at
    text failure_code
    text failure_message
  }
  EXTRACTION_ATTEMPT {
    uuid id PK
    uuid run_id FK
    int number
    enum outcome "succeeded | retryable_error | failed | lease_lost | superseded | released"
    jsonb prompt
    jsonb raw_response
    text model
    int input_tokens
    int output_tokens
  }
  EXTRACTED_VALUE {
    uuid id PK
    uuid version_id FK
    uuid run_id FK
    text field_key "unique per version"
    enum field_type "string | date | money | number | percent"
    jsonb value "canonical, null for a gap"
    text raw "value as written in the document"
    text quote
    int quote_start "offset into parsed_text"
    int quote_end
    enum gap_reason
    text gap_detail
    uuid previous_value_id FK
    enum comparison "new | unchanged | changed | not_comparable"
  }
  REVIEW {
    uuid id PK
    bigint sequence UK "insertion order; defines the latest review"
    uuid value_id FK
    enum action "approve | correct"
    jsonb corrected_value
    text note
    enum origin "reviewer | carried_over"
    uuid carried_from_review_id FK
    bigint based_on_sequence "review it was written against, 0 for none"
  }
```

Why it is shaped this way:

- **Version is the unit of truth.** A version is immutable once created: its PDF, and its parsed text once written, never change. Evidence offsets point into `parsed_text`, so version N's review UI keeps working after N+1 exists.
- **Run is the unit of work and the outbox record.** A run row with `status = queued` is the durable intent to extract. Redis holds only a copy of that intent ([ADR 0004](adr/0004-run-row-is-the-outbox-reconciler-re-enqueues.md)). A user retry creates a new run, so failed runs stay as history.
- **Attempt is the unit of execution.** Each claim of a run creates an attempt row whose id is the fencing token. Prompt, raw response, model, usage and outcome are stored per attempt, so a crash mid-call or a malformed first response is still visible ([ADR 0011](adr/0011-llm-structured-output-and-attempt-log.md)).
- **Values belong to a version**, unique per `(version_id, field_key)`, written once by the run that succeeds. They are never updated.
- **Reviews live beside values and are append-only.** The latest review, by `review.sequence` (insertion order, never a timestamp, which can tie), is the effective one. A carried-over review is a new row with `origin = carried_over` and a pointer to the review it copies, so provenance is a chain of rows rather than a flag ([ADR 0007](adr/0007-reviews-are-append-only-records-beside-values.md)).
- **The original PDF is in Postgres** (`bytea`, in its own table so listing versions never reads blobs). At this scale it keeps one system of record and one backup; section 11 moves it to object storage.

Database-enforced invariants (not just application checks, [ADR 0015](adr/0015-database-enforced-invariants.md)):

| Invariant                                                                                                     | Enforcement                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| At most one active run per version                                                                            | partial unique index on `extraction_run(version_id)` where status is `queued` or `extracting`              |
| At most one successful run per version                                                                        | partial unique index on `extraction_run(version_id)` where status is `extracted`                           |
| One value per field per version                                                                               | unique `(version_id, field_key)`                                                                           |
| Version numbers are dense and unique                                                                          | unique `(document_id, number)`; number comes from an atomic increment on the document row                  |
| A stale worker cannot commit                                                                                  | every write by a worker matches `current_attempt_id` and `status = 'extracting'`                           |
| A value is either found with raw, quote and offsets, or a gap with a reason                                   | CHECK constraints on `extracted_value`                                                                     |
| Runs are internally consistent                                                                                | CHECK: extracting has a lease, failed has a reason, terminal has `finished_at`, attempts within the budget |
| Values, reviews and PDF bytes never change; a version's identity never changes; `parsed_text` is written once | triggers rejecting `UPDATE`/`DELETE`                                                                       |
| Two reviews of a value are never based on the same state (optimistic concurrency, ADR 0017)                   | unique `(value_id, based_on_sequence)`; CHECK `based_on_sequence < sequence`                               |

The partial indexes are declared in `schema.prisma` (Prisma's `partialIndexes` preview), in Postgres's canonical predicate form; CHECK constraints and triggers are hand-written in the migration. Integration tests assert each of them and fail if the migrations and the schema ever drift apart.

## 4. Extraction run state machine

```mermaid
stateDiagram-v2
  [*] --> queued: upload, seed, or user retry (new run row)
  queued --> extracting: claim (attempt_count + 1, new lease)
  extracting --> extracting: lease expired, another worker re-claims
  extracting --> extracted: fenced commit of values
  extracting --> queued: retryable error with attempts left, or graceful shutdown releases the lease
  extracting --> failed: permanent error, or attempts exhausted
  queued --> superseded: newer version uploaded
  extracting --> superseded: newer version uploaded
  extracted --> [*]
  failed --> [*]
  superseded --> [*]
```

- `extracted`, `failed` and `superseded` are terminal. Nothing transitions out of them.
- **Claim** succeeds only if the run is `queued`, or `extracting` with an expired lease, and `attempt_count < max_attempts`. Otherwise the job is a no-op, and a non-terminal run with no attempts left is marked `failed` (`attempts_exhausted`).
- **Lease**: 30 s, renewed by a heartbeat every 10 s. A heartbeat that matches no row (lease lost, or superseded) aborts the in-flight LLM call.
- **Retry budget**: `max_attempts = 3`, counted in Postgres so a Redis flush cannot reset it. After a retryable error the run returns to `queued` with `retry_at = now + backoff` (5 s doubling to 60 s by default); the BullMQ job is re-delayed to that time (`moveToDelayed` + `DelayedError`), and the reconciler honours `retry_at` when it re-adds a job after a flush. A graceful-shutdown release does not spend an attempt; a crash (lease expiry) does, so crash loops end.
- **Document status** is the status of the latest run of the document's newest version: `queued | extracting | extracted | failed`.

Timings are environment-configurable; the values above are the defaults.

## 5. Redis and Postgres: where the line is, and how they stay consistent

**Postgres holds everything that must survive**: documents, versions, PDFs, parsed text, runs, attempts, values, reviews. **Redis holds only BullMQ jobs**, and each job is `{ runId }` with `jobId = runId`. Every job can be rebuilt from Postgres, so Redis runs without persistence in Compose: every Redis restart is a `FLUSHALL`, and the system has to handle it ([ADR 0003](adr/0003-postgres-is-the-system-of-record-redis-is-disposable.md)).

```mermaid
sequenceDiagram
  participant UI
  participant API
  participant PG as Postgres
  participant R as Redis (BullMQ)
  participant W as Worker
  participant C as Claude
  UI->>API: POST /documents (multipart PDF)
  API->>PG: BEGIN, insert document, version, file, run(queued), COMMIT
  API-->>R: add(jobId = runId), fail-fast, errors logged
  API->>UI: 201, status queued
  R->>W: job { runId }
  W->>PG: claim: queued to extracting, attempt + 1, new attempt id
  W->>PG: parse PDF once, write parsed_text if null
  W->>C: messages.parse(prompt + text, output schema)
  loop every 10 s
    W->>PG: heartbeat (fenced)
  end
  C-->>W: per field: status, raw, quote
  W->>W: validate evidence, normalise, decide carry-over (pure, packages/core)
  W->>PG: BEGIN, fenced run to extracted, insert values and carried reviews, log attempt, COMMIT
  UI->>API: GET /documents/:id (poll)
```

Rules that keep the two stores consistent:

1. **Postgres commits first, then Redis.** The API commits the run, then adds the job. If the add fails (Redis down, timeout), the upload still succeeds; the reconciler adds the job later. The producer connection disables the ioredis offline queue, and the dispatcher defers at once when the connection is not ready, so a Redis outage never slows an upload; a connected `add` is bounded by a 1 s timeout. (BullMQ's `skipWaitingForReady` must stay off with the offline queue disabled: its start-up `INFO` would fail and the failed initialisation is cached, which an integration test caught.)
2. **The reconciler is the guarantee; the API's enqueue is only the fast path.** On worker start and every 10 s it finds runs that are `queued`, or `extracting` with an expired lease, and re-adds them with `jobId = runId`. BullMQ ignores a job id that already exists, so re-adding is safe. It runs in-process on a timer, not as a BullMQ job scheduler, because a scheduler would be deleted by the same `FLUSHALL` it is meant to recover from.
3. **Finished jobs are removed from Redis** (`removeOnComplete` and `removeOnFail` set to remove immediately). Postgres keeps the history. If a finished job stayed in Redis, its id would block the reconciler from re-adding a run that still needs work.
4. **Postgres decides whether work happens.** A job is only a hint. The worker claims the run with a guarded `UPDATE`; duplicate, stale or late jobs find nothing to claim and complete as no-ops.
5. **Fencing.** The claim stores a fresh attempt id in `current_attempt_id`. Heartbeats and the final commit match on it. A worker that lost its lease (paused, partitioned, slow) cannot write.
6. **One transaction per state change, never held across I/O.** The LLM call happens outside any transaction. Values, carried reviews, the run's final status and the attempt log commit together or not at all.
7. **Seeding goes through the same path.** The seed writes documents, versions and `queued` runs to Postgres only; the reconciler enqueues them when the worker starts. The seed never talks to Redis.

## 6. API contract

JSON over HTTP. Request bodies and responses are defined as zod schemas in `packages/contracts`; the API validates input with them and validates every response before sending it (a mismatch is a 500, never a client error). The web app parses responses with the same schemas. Errors use RFC 9457 problem details (`application/problem+json`) with a stable `code`: `VALIDATION_FAILED`, `NOT_FOUND`, `UNSUPPORTED_MEDIA_TYPE`, `NOT_A_PDF`, `PAYLOAD_TOO_LARGE`, `RUN_NOT_RETRYABLE`, `VERSION_NOT_CURRENT`, `REVIEW_CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`, and `API_UNAVAILABLE` from the web app's proxy only. Uploads, new versions and retries share one per-IP rate limit and reviews have another; over either, `429 RATE_LIMITED` with `Retry-After` ([ADR 0020](adr/0020-abuse-protection-for-a-public-demo.md)). The OpenAPI 3.1 document is generated from the same schemas and served at `/openapi.json`, with a docs page at `/docs` ([ADR 0018](adr/0018-openapi-generated-from-the-contracts.md)). Each read endpoint runs its queries in one `REPEATABLE READ` transaction, so a concurrent upload can never produce a half-updated view.

| Method and path                       | Purpose                                                                                                                                                                                           | Success                                   | Notable errors                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /documents`                     | Multipart, fields in any order: `type`, optional `title` (default: file name), `file`. Creates document, version 1 and a queued run.                                                              | `201` + document detail, `Location`       | `400` invalid or missing field, `413` too large (10 MiB default), `415` not multipart or not a PDF (`%PDF-` in the first 1024 bytes), `429` |
| `POST /documents/:id/versions`        | Multipart: `file`. Creates version N+1 and a queued run; supersedes active runs of older versions.                                                                                                | `201` + document detail                   | `404`, `413`, `415`, `429`                                                                                                                  |
| `GET /documents`                      | List: title, type, status, current version number, progress.                                                                                                                                      | `200`                                     |                                                                                                                                             |
| `GET /documents/:id`                  | Current version (without its text), status, run info (attempts, failure, last error), version history, values once extracted.                                                                     | `200`                                     | `400` malformed id, `404`                                                                                                                   |
| `GET /documents/:id/versions/:number` | Any version, read-only, including `text` (parsed text) for highlighting.                                                                                                                          | `200`                                     | `404`                                                                                                                                       |
| `GET /documents/:id/progress`         | `{ documentId, versionNumber, status, pending, approved, corrected, carriedOver, total }` for the current version (zeros until it is extracted).                                                  | `200`                                     | `404`                                                                                                                                       |
| `POST /values/:id/review`             | `{ action: "approve", note?, expectedSequence }` or `{ action: "correct", value, note?, expectedSequence }`. Appends a review ([ADR 0017](adr/0017-review-optimistic-concurrency-and-replay.md)). | `201` + updated value; `200` for a replay | `400` value fails type validation, `404`, `409 VERSION_NOT_CURRENT`, `409 REVIEW_CONFLICT` (with the current value), `429`                  |
| `POST /documents/:id/retry`           | New run for the newest version when its latest run is `failed`; the failed run stays as history.                                                                                                  | `202` + document detail                   | `404`, `409 RUN_NOT_RETRYABLE` (also for the second of two concurrent retries), `429`                                                       |
| `GET /healthz`, `GET /readyz`         | Liveness; readiness checks Postgres. Redis is reported but does not fail readiness, because uploads work without it.                                                                              | `200`                                     | `503`                                                                                                                                       |
| `GET /openapi.json`, `GET /docs`      | The OpenAPI 3.1 document, and Swagger UI for it (assets served locally).                                                                                                                          | `200`                                     |                                                                                                                                             |

A value in responses:

```jsonc
{
  "id": "…",
  "field": "total_amount",
  "type": "money",
  "label": "Total amount",
  "status": "found", // or "gap"
  "value": { "amount": "6126.45", "currency": "USD" },
  "effectiveValue": { "amount": "6126.45", "currency": "USD" }, // the correction, if any
  "raw": "$6,126.45",
  "evidence": { "quote": "Total Due: $6,126.45", "start": 675, "end": 695, "occurrences": 1 },
  "gap": null, // { "reason": "quote_not_in_text", "detail": "…", "rejectedQuote": "…", "rejectedRaw": "…" }
  "review": { "state": "pending", "current": null }, // approved | corrected | carried_over
  "comparison": "changed", // new | unchanged | changed | not_comparable
  "previous": {
    "versionNumber": 1,
    "value": { "amount": "5230.29", "currency": "USD" },
    "raw": "$5,230.29",
    "quote": "Total Due: $5,230.29",
    "gapReason": null,
    "review": { "action": "approve", "origin": "reviewer" /* … */ },
  },
}
```

Review semantics: a correction never overwrites the extracted value; the UI shows the corrected value as effective and the extracted value beside it. A correction is given in canonical form for its field type (`yyyy-mm-dd`, a plain decimal string, `{ amount, currency }`, text) and validated by the same rules as extraction. Reviews are accepted only on values of a document's newest version; older versions are read-only history.

Concurrency ([ADR 0017](adr/0017-review-optimistic-concurrency-and-replay.md)): `review.current.sequence` is the value's state. The client sends the sequence it last saw as `expectedSequence` (`null` for an unreviewed value). If the value has been reviewed since, the answer is `409 REVIEW_CONFLICT` and the problem details carry the value as it is now. An identical request based on the same state (a double click, a retried request) is a replay: `200`, no new row.

## 7. Evidence algorithm

The model returns, per field, `status` (`found` / `not_found`), `raw` (the value exactly as written) and `quote` (the shortest passage that contains the label and the value, usually one line). The model does not normalise values; our code does ([ADR 0006](adr/0006-evidence-quote-and-raw-verbatim-checks.md)).

Validation for each expected field, in order (all pure functions in `packages/core`):

1. Field missing from the response: gap `missing_from_response`.
2. `status = not_found`: gap `not_found`, with the model's note as detail. Never a guess.
3. Locate `quote` in the version's `parsed_text` with whitespace normalisation only: every maximal run of Unicode whitespace becomes one space on both sides, and the quote is trimmed. Matching is exact and case-sensitive. No match: gap `quote_not_in_text`; the rejected quote is kept for the reviewer to see.
4. `raw` must occur inside the normalised quote. Otherwise: gap `raw_not_in_quote`.
5. Normalise `raw` by field type. Failure (for example an ambiguous `03/04/2025`): gap `unparseable_value`.
6. Otherwise the value is `found`, stored with `quote_start`/`quote_end` mapped back to offsets in the original `parsed_text` (a normalised-to-original index map) and the number of occurrences.

Canonical values (equality for carry-over is deep equality of these):

| Type      | Raw examples                   | Canonical                                                                     |
| --------- | ------------------------------ | ----------------------------------------------------------------------------- |
| `string`  | `MERIDIAN OFFICE SUPPLIES LLC` | whitespace-collapsed string                                                   |
| `date`    | `2025-09-14`, `March 1, 2025`  | `"2025-03-01"`; all-numeric dates other than ISO are rejected as ambiguous    |
| `money`   | `$5,230.29`, `$1,985`          | `{ "amount": "5230.29", "currency": "USD" }`, decimal string, `$` read as USD |
| `number`  | `24`, `twenty-four (24)`       | `"24"` when exactly one numeric token is present                              |
| `percent` | `4.2%`                         | `"4.2"`                                                                       |

Two verbatim checks mean the model cannot introduce a value that is not literally in the document; prompt injection inside a document can at most make it choose a different verbatim string, which a reviewer still has to approve. The parsed text comes from unpdf (a `pdf.js` build with no code-evaluation path); a spike on the fixtures showed it keeps line structure and collapses column padding ([ADR 0013](adr/0013-pdf-text-extraction-with-unpdf.md)). The lease's `twenty-four (24)\nmonths` shows why newlines must match spaces.

## 8. Re-extraction and carry-over

When version N commits, inside the same transaction:

1. **Baseline** = the newest version M < N of the same document whose run is `extracted`. None: every value is `comparison = new`, pending.
2. For each field, with `prev` = the baseline value and `cur` = the new value:
   - Both `found`, `canonical(cur.value) == canonical(prev.value)` (extracted values, not corrected ones), and `normalise(prev.quote)` occurs in `normalise(N.parsed_text)`: `comparison = unchanged`. If `prev` has an effective review, insert a copy on `cur` with `origin = carried_over` and `carried_from_review_id = prev review`.
   - Either side is a gap: `comparison = not_comparable`, pending. A gap has no evidence to anchor on, so absence is re-confirmed.
   - Otherwise: `comparison = changed`, pending.
   - Always set `previous_value_id = prev.id` so the UI can show the previous value and review.

Why this holds up ([ADR 0008](adr/0008-carry-over-rule.md)):

- **Text moving around does not matter.** The check is "does the old evidence still exist anywhere", not "at the same offset", so inserted paragraphs and reflowed columns do not reset reviews.
- **A different but equivalent quote is tolerated.** We test the _old_ quote against the _new text_, never quote against quote. If the model picks `INV-2025-0847` this time and `Invoice Number: INV-2025-0847` last time, the old passage still exists and the value is equal, so the review carries.
- **Both conditions are needed.** Same value but evidence gone means the passage the reviewer approved no longer exists. Evidence present but a different value means the model read something else this time. Either way a human looks again.
- **Corrections carry too.** If the reviewer corrected v1 and v2's extraction and evidence are unchanged, the correction still applies.
- **On the fixtures**: v2 changes the due date (`Due Date: 2025-10-14` is gone) and the total (`Total Due: $5,230.29` is gone). Invoice number, issue date and vendor carry over. The reviewer sees exactly two pending values.
- **Known limit**: a very short quote (for example a bare `24`) can survive in unrelated text. Value equality still has to hold, and the prompt asks for label-plus-value lines. A property test covers shifted text; a fixture test covers the brief's two-change case.

**Implementation.** The rule is a pure function in `packages/core` (`decideCarryOver`), unit-tested on the real invoice v1/v2 text and property-tested with fast-check (inserted, removed and reflowed text around unchanged evidence; any equivalent quote; old evidence removed). `packages/db` runs it inside the fenced commit transaction: load the baseline values with their effective reviews, insert the new values with `comparison` and `previous_value_id`, insert carried reviews. The baseline cannot change while this runs: older runs were superseded when this version was uploaded and retry applies only to the current version, and reviews of older versions are refused once a newer version exists (checked under a share lock on the document row, which the upload updates). A carried review is itself carried again by the next version, pointing at the row it copies.

**Concurrent versions** ([ADR 0009](adr/0009-supersede-older-runs-when-a-new-version-arrives.md)): uploading version N+1 makes it current immediately and, in the same transaction, marks every `queued`/`extracting` run of older versions `superseded`. A worker still running an older version finds its heartbeat or commit fenced out and discards its result. So the baseline for N+1 is always fixed before N+1 starts, regardless of which worker finishes first, and no LLM call is spent on a version nobody will review. Superseded versions remain queryable.

## 9. Failure modes

| Failure (from the brief or found in design)                                       | Outcome                                                 | Mechanism                                                                                                                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM is slow when a user uploads                                                   | Upload returns in one DB round trip with `queued`       | No parsing or LLM in the request path                                                                                                                            |
| `docker compose restart` mid-extraction                                           | Completes after restart                                 | SIGTERM: worker stops claiming, aborts the in-flight call after the grace period, releases the lease (`extracting` to `queued`); the reconciler re-adds on start |
| Worker container killed (SIGKILL) mid-extraction                                  | Completes, or `failed` with reason after 3 attempts     | Lease expires within 30 s; the reconciler re-adds; next claim is attempt + 1                                                                                     |
| Same version extracted twice (retry, crash recovery, double click, duplicate job) | One set of values                                       | Partial unique indexes, guarded claim, fencing, unique `(version, field)`                                                                                        |
| LLM 429 / 5xx / overloaded / timeout                                              | Retried with backoff, then `failed` and retryable       | Error taxonomy in `core`; attempts counted in Postgres                                                                                                           |
| LLM auth error, bad request, refusal, truncated output                            | `failed` immediately with the reason                    | Classified as permanent                                                                                                                                          |
| PDF cannot be parsed, or has no text layer                                        | `failed` with reason (`pdf_unreadable`, `no_text`)      | Parsing runs inside the run; the upload only checks size and `%PDF-` magic bytes                                                                                 |
| Redis `FLUSHALL` then restart                                                     | Nothing lost; mid-extraction documents complete         | Postgres untouched; reconciler re-adds `queued` and expired-lease runs; an in-flight worker still commits through its valid lease                                |
| Redis down during upload                                                          | Upload succeeds; extraction starts when Redis returns   | Commit-then-enqueue, fail-fast producer, reconciler                                                                                                              |
| Postgres down                                                                     | API returns 503; nothing half-written                   | Readiness fails; jobs error and are retried by BullMQ; leases expire and recovery resumes                                                                        |
| Worker dies after the LLM answered, before commit                                 | Re-run (one extra LLM call), same outcome               | Single commit transaction; nothing partial                                                                                                                       |
| Worker dies after commit, before BullMQ acknowledges                              | No-op on redelivery                                     | Run is terminal; claim matches nothing                                                                                                                           |
| Model invents a quote                                                             | Gap `quote_not_in_text` with the rejected quote visible | Verbatim check against this version's text                                                                                                                       |
| Model quotes a real line but reports another value                                | Gap `raw_not_in_quote`                                  | Raw-in-quote check                                                                                                                                               |
| Field absent from the document (`median_household_income`)                        | Gap `not_found` with the model's note                   | Explicit status in the output schema                                                                                                                             |
| New version while the previous one is extracting                                  | New version becomes current; older run `superseded`     | Supersede in the upload transaction; fencing; heartbeat abort                                                                                                    |
| Two new versions uploaded at the same moment                                      | Both stored as N+1 and N+2; N+1's run superseded        | Atomic version counter on the document row                                                                                                                       |
| Review of an older version                                                        | `409 VERSION_NOT_CURRENT`                               | Checked under a share lock on the document row, which an upload updates                                                                                          |
| Two reviewers decide on the same value at once, or a double click                 | One review; the stale one gets `409 REVIEW_CONFLICT`    | Expected sequence checked under the value's row lock; unique `(value_id, based_on_sequence)`; identical repeats are replays                                      |
| A client floods uploads or reviews (public demo)                                  | `429 RATE_LIMITED` with `Retry-After`                   | Per-IP limits in the API; client IP only from trusted proxies (ADR 0020)                                                                                         |
| The day's LLM budget is spent                                                     | Run `failed` with `llm_daily_limit`, retryable later    | Call reserved in Postgres before it is made; the limit check is the same statement                                                                               |
| The web app cannot reach the API                                                  | `502`/`504` problem details, shown as an error state    | Same-origin proxy with a timeout; failure logged                                                                                                                 |
| Several worker replicas reconcile at once                                         | No duplicates                                           | Job-id dedupe plus guarded claim                                                                                                                                 |
| Prompt injection inside a PDF                                                     | Cannot create unverifiable values                       | Document passed as delimited data; schema-constrained output; both verbatim checks; every value needs human review                                               |

## 10. Testing strategy

Tests prove behaviour; the cheapest test that proves a behaviour wins. Vitest everywhere.

| Layer                               | Runs against                                                                          | Covers                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit (`packages/core`)              | Pure functions, no I/O                                                                | Whitespace-normalised location and offset mapping; each gap reason; every normaliser; carry-over on the real v1/v2 fixture text (exactly due date and total change); shifted-text and equivalent-quote cases; claim and transition rules; prompt and schema snapshots; a check that the field catalogue matches `fixtures/expected-fields.json`                                                 |
| Integration (`db`, `api`, `worker`) | Real Postgres and Redis (CI service containers, local Compose), fake LLM adapter      | Upload is a single transaction and returns before any extraction; duplicate and concurrent jobs produce one value set; lease expiry and recovery; attempts bounded across a Redis flush; `FLUSHALL` while queued and while extracting; Redis down at upload; permanent and retryable LLM errors; hallucinated quote; supersede race; v1 to v2 carry-over; review rules; partial indexes present |
| API contract                        | Fastify `inject`                                                                      | Status codes, problem details, zod response schemas, rate limits and trusted proxies; the OpenAPI document validated against the official 3.1 schema, and checked against the registered routes in both directions                                                                                                                                                                              |
| Web                                 | Vitest, Testing Library and jsdom                                                     | Attention order and summary sentence, formatting, correction input per field type, highlight segmentation, polling decisions, the API client and the proxy, value states, conflict and version handling with the draft kept, the pinned version, list states                                                                                                                                    |
| End to end                          | Playwright against `docker compose` with the fake-LLM overlay, in CI (`pnpm e2e`)     | Seeded documents extract; approve three invoice values and correct one; upload v2; exactly the two changed values pending with their previous values; version 1 read-only; a gap visible; axe WCAG 2.1 A and AA on every screen                                                                                                                                                                 |
| Model comparison (opt-in)           | Real Anthropic API, needs a key, not in CI (`pnpm --filter @lomi/worker eval:models`) | Every golden entry three times on Haiku 5.5, Sonnet 5.5 and Opus 5.5: field accuracy, gaps, evidence pass rate, latency, tokens, cost ([ADR 0016](adr/0016-default-model-claude-sonnet-5-5.md))                                                                                                                                                                                                 |
| System smoke and chaos              | `docker compose` with the fake-LLM overlay, in CI                                     | Seeded documents end extracted; `scripts/chaos/run.ts`: compose restart, worker SIGKILL, FLUSHALL with restart, Redis down at upload, double retry, a new version during extraction, and two revisions during extraction with the worker killed, each ending in the correct final state and never stuck                                                                                         |

Every bug gets a failing test first. Failure-mode tests drive the worker's processor function directly, so duplicate delivery and crashes are deterministic rather than timing-dependent.

## 11. What changes at 10,000 documents

- **Storage**: PDFs move to object storage keyed by SHA-256; Postgres keeps metadata. Old attempts' raw responses move to cold storage after N days.
- **Throughput and cost**: BullMQ concurrency and a rate limiter sized to the Anthropic rate limits; per-document-type model choice measured against reviewer corrections, starting from the Step 2 model comparison; the Message Batches API for backfills and re-extraction sweeps (its rate taken from the official pricing page when adopted); prompt caching for the system prompt and schema once they exceed the cacheable minimum.
- **Reconciler**: a single leader (Postgres advisory lock) scanning an index on `(status, lease_expires_at)` and re-adding in bulk, instead of every replica scanning.
- **Reads**: keyset pagination and filters (needs review, failed) on the list; progress counts maintained per version instead of aggregated per request; ETag on polled endpoints, or server-sent events once many reviewers watch the same queue.
- **Documents**: longer PDFs need page-aware chunking and page numbers in evidence; scanned PDFs need OCR; document types become data, not code.
- **Abuse limits**: rate-limit counters move to a shared store (a Postgres table, or a Redis separate from the job queue) once the API runs more than one instance; per-tenant quotas replace the single daily LLM cap.
- **Operations**: auth and reviewer identity on every review, audit export, metrics (queue depth, run latency, failure and gap rate per field, correction rate per field as the model-quality signal), tracing across API, queue and worker, PgBouncer.

## 12. Changes from the initial plan

The initial plan (eleven decisions in the Step 0 brief) is kept with these changes, each with an ADR:

1. Added `packages/contracts` so `web` never depends on `db` or `core`; `db` also owns the guarded data-access functions ([ADR 0001](adr/0001-monorepo-layout-and-package-boundaries.md)).
2. Superseding cancels older runs at upload time instead of letting them settle ([ADR 0009](adr/0009-supersede-older-runs-when-a-new-version-arrives.md)).
3. The model returns `raw` as well as `quote`; our code normalises `raw`, and `raw` must appear in the quote ([ADR 0006](adr/0006-evidence-quote-and-raw-verbatim-checks.md)).
4. Idempotency is enforced by partial unique indexes and fencing tokens as well as the commit guard; the retry budget lives in Postgres ([ADR 0005](adr/0005-leases-with-fencing-tokens.md)).
5. Finished BullMQ jobs are removed immediately, the producer fails fast, and the reconciler is a timer, not a BullMQ scheduler ([ADR 0004](adr/0004-run-row-is-the-outbox-reconciler-re-enqueues.md)).
6. Parsing happens in the worker as part of the run, so a parse failure is a visible `failed` state ([ADR 0010](adr/0010-parse-in-the-worker-store-text-once.md)).
7. Prompt and response are logged per attempt rather than per run ([ADR 0011](adr/0011-llm-structured-output-and-attempt-log.md)).
8. Carry-over compares extracted values, not corrected ones; gaps never carry over ([ADR 0008](adr/0008-carry-over-rule.md)).
9. Toolchain pins differ from "latest" where the latest breaks something we verified: Node 24 LTS (Prisma does not list 26 yet), pnpm 10 (not 12), TypeScript 6 (not 7) ([ADR 0002](adr/0002-toolchain-and-version-pins.md)).

Changes made while implementing Step 1:

10. The partial unique indexes are declared in `schema.prisma` (Prisma 7 `partialIndexes` preview) rather than hand-written, because Prisma reports an index missing from the schema as one to drop; CHECK constraints and append-only triggers are new and hand-written ([ADR 0015](adr/0015-database-enforced-invariants.md)).
11. "Latest review" is defined by a database sequence, not a timestamp.
12. Read models run in a `REPEATABLE READ` snapshot; a concurrent-upload test showed inconsistent reads without it.
13. The enqueue fast path defers immediately when Redis is not connected instead of waiting for its timeout.

Changes made while implementing Step 2:

14. The default model is `claude-sonnet-5-5` at effort `low`, chosen from a measured comparison ([ADR 0016](adr/0016-default-model-claude-sonnet-5-5.md)). The refusal fallback is not used (not documented as compatible with structured output).
15. The model call uses `messages.create` with `output_config.format`, not `messages.parse`, so refused or truncated responses are still logged before failing ([ADR 0011](adr/0011-llm-structured-output-and-attempt-log.md)).
16. Backoff lives in Postgres (`extraction_run.retry_at`, new migration); BullMQ only provides the timer. A graceful-shutdown release does not spend an attempt.
17. The retry endpoint returns the document detail (`202`), so the UI can refresh in one round trip.
18. The bundled pdf.js has no code-evaluation option or path; a parser test guards that instead of a setting.

Changes made while implementing Step 3:

19. Reviews carry `based_on_sequence` and the API requires `expectedSequence`: stale reviews are rejected with `409 REVIEW_CONFLICT`, identical repeats are replays (`200`, no row). A unique index backs it in the database ([ADR 0017](adr/0017-review-optimistic-concurrency-and-replay.md)).
20. A review share-locks the document row, so an upload of a newer version and a review of the previous one serialise; this keeps the carry-over baseline frozen without a separate lock.
21. Corrections are sent in canonical form, not as written in a document; the API validates them by field type and stores the canonical value.
22. The OpenAPI document is generated from the zod contracts, and the API refuses to register a route the document does not describe ([ADR 0018](adr/0018-openapi-generated-from-the-contracts.md)).
23. Progress counts the stored values, so a version that is still queued or extracting reports zeros with its status rather than counting fields it has not produced.

## 13. Review UI

The bar from the brief: a reviewer understands what needs their attention within five seconds of opening a page. Each screen therefore leads with one sentence that says it, and everything below is ordered by it ([ADR 0019](adr/0019-review-ui.md)).

**Documents list.** Ordered failed, needs review, in progress, done (newest first within each), under a one-line summary such as "1 failed, 2 need review." Each row shows title, type, status, current version and review progress (a bar for a glance, words for the meaning: "2 of 5 need review"). A failed row shows the failure message and Retry. Upload a document, or a new version of an existing one, from a dialog. Below 640 px the table becomes a stacked list.

**Document page.** The summary sentence comes first, set large: "2 need review: 1 changed, 1 gap" (a colon when the breakdown covers every pending value, "including" otherwise), followed by what is already decided ("3 carried over from the previous version."). Values follow in attention order: changed, needs review, gaps, then approved, corrected and carried over, keeping catalogue order within each group. Each value shows:

- its state, by name and colour, and its effective value;
- its quote, as a button that highlights and scrolls to the passage in the version's parsed text, at the stored offsets (overlapping quotes are split into segments; underlines take the most urgent state among them);
- when changed, the previous version's value and review beside the new value;
- for a gap, the reason, the model's note and the rejected quote;
- for a correction, the original extraction under the effective value.

Carried-over values are smaller and muted. A version switcher links every version; earlier ones are read-only.

**Corrections.** One input per field type: a date picker, an amount with a currency, a decimal field, or text. Input is validated as the reviewer types with the API's own rule (`validateCorrection`, re-exported by the contracts), and the canonical form is shown before saving ("Will be saved as 6126.45 USD").

**Concurrency in the UI** (with [ADR 0017](adr/0017-review-optimistic-concurrency-and-replay.md)):

- Every review sends the sequence of the review the row shows.
- `409 REVIEW_CONFLICT`: the row takes the server's current value, says what it is now and that the reviewer's decision was not saved, and keeps their correction draft open.
- `409 VERSION_NOT_CURRENT`: the same, and the page shows that a newer version exists.
- `/documents/:id` pins the version that was current when it opened. When a newer version appears, a banner offers to switch instead of swapping content under the reviewer; the old values become read-only. Drafts are kept per field at page level, so they survive the switch.
- A double submit is a replay (`200`); the row says the review was already saved.

**Live status.** Queries poll every 2 s only while the list has a queued or extracting document, or the viewed version is queued or extracting, and stop when everything is settled ([ADR 0012](adr/0012-ui-polls-while-work-is-active.md)). Status changes are announced in one polite live region. Status badges have a fixed width and the summary area a fixed minimum height, so a change of status does not move the page.

**Data path.** Browser to `/api/*`, a Route Handler that forwards to `API_URL` read at runtime ([ADR 0014](adr/0014-web-talks-to-api-through-same-origin-proxy.md)). Bodies are streamed both ways, only `content-type`, `accept` and `x-request-id` are forwarded, each path segment is encoded, and an unreachable API is a `502 API_UNAVAILABLE` problem. Every response is parsed with the contract schema; a mismatch is shown as an error and not retried (only network errors and 5xx are).

**Visual language.** Neutral cool greys; Tailwind's default palette is removed, so every colour in the theme is either neutral or names a state:

| State                | Text      | Tint      | Stripe    |
| -------------------- | --------- | --------- | --------- |
| Needs review         | `#1E4DB0` | `#EAF0FC` | `#2F64D6` |
| Changed              | `#8A4500` | `#FCEFD9` | `#BD760A` |
| Gap                  | `#6A2BB0` | `#F2EBFC` | `#8A52D4` |
| Approved             | `#196638` | `#E5F3E9` | `#2E8A4E` |
| Corrected            | `#0A6470` | `#E1F2F4` | `#14808C` |
| Carried over         | `#4A5E52` | `#ECF1ED` | `#9AB0A2` |
| Failed               | `#A4241A` | `#FBE9E7` | `#C8372C` |
| Queued or extracting | `#545E6C` | `#ECEFF3` |           |

Every text colour reaches at least 5.7:1 on its tint and 6.5:1 on white (WCAG AA asks for 4.5:1). The state is always named in words as well; stripes are a supplementary cue. IBM Plex Sans sets the interface. IBM Plex Mono is used only for the parsed text and the quotes from it, because that is the text as the machine read it.

**Accessibility.** One `h1` per page, the summary as an `h2` and each value as an `h3`; values form an ordered list, each item labelled by its heading. Every input has a label. Every action is a button reachable by keyboard, with a visible focus ring. The upload dialog is Radix Dialog (focus trap, Escape). The end-to-end test runs axe with WCAG 2.1 A and AA rules on every screen it visits.

**Tests.** Unit tests cover attention order and the summary sentence, formatting, correction input, highlight segmentation, the API client and the proxy. Component tests (Testing Library, jsdom) cover value states, the correction form per field type, conflict and version-change handling with the draft kept, attention order on the page, the pinned version, and the list's order, failure, empty and error states. A Playwright test runs against the Compose stack with the fake LLM, locally with `pnpm e2e` and in CI.

Changes made while implementing Step 5:

24. Abuse protection for the public demo: per-IP rate limits on uploads and reviews in the API, the client address trusted only from named proxy addresses, and a daily cap on LLM calls reserved in Postgres ([ADR 0020](adr/0020-abuse-protection-for-a-public-demo.md)).
25. A production overlay (`docker-compose.prod.yml`) for one small VM: Caddy for TLS as the only public listener, no host ports for the other services, memory limits for 4 GB, log rotation ([docs/DEPLOY.md](DEPLOY.md)).
