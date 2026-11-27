# 0004. The run row is the outbox; a reconciler re-enqueues

Date: 2026-11-27 · Status: Accepted

## Context

An upload must commit to Postgres and get a job into Redis. There is no transaction across the two. Enqueue-before-commit can run work for data that does not exist; commit-then-enqueue can lose the enqueue if the process or Redis dies in between.

## Decision

- The upload transaction writes the version and an `extraction_run` with `status = queued`. That row is the outbox record.
- After commit, the API adds a job with `jobId = runId` (fast path). The producer's Redis connection has the offline queue disabled so an outage fails fast; failures are logged and never fail the request.
- The worker runs a reconciler on start and every 10 s: it selects runs that are `queued`, or `extracting` with an expired lease, and re-adds them with `jobId = runId`. BullMQ ignores an id that already exists, so this is idempotent. It runs on an in-process timer; a BullMQ job scheduler would be deleted by the `FLUSHALL` it must recover from.
- Jobs are removed from Redis as soon as they complete or fail. A retained finished job would make BullMQ ignore the reconciler's re-add for a run that still needs work.
- Seeding writes `queued` runs to Postgres only; the reconciler enqueues them.

## Consequences

- One mechanism covers lost enqueues, restarts, killed containers and `FLUSHALL`.
- Worst-case extra latency after a failure is lease length plus one reconcile interval (about 40 s with defaults).
- Every replica runs the reconciler. That is safe (dedupe plus guarded claim); at scale it becomes a single leader behind an advisory lock.
- BullMQ's own failed-job history is gone; the attempt log in Postgres replaces it.
