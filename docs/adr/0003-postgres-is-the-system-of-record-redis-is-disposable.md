# 0003. Postgres is the system of record, Redis is disposable

Date: 2026-11-27 · Status: Accepted

## Context

The brief requires Postgres as the system of record and a Redis-backed job queue, and states that a `FLUSHALL` must lose nothing a user can see. Two stores can disagree; the design has to say which one wins.

## Decision

- Postgres stores every durable fact: documents, versions, original PDFs, parsed text, runs, attempts (prompt, raw response, usage), values and reviews.
- Redis stores only BullMQ jobs of the form `{ runId }` with `jobId = runId`. Every job can be rebuilt from Postgres.
- When the stores disagree, Postgres wins. A job is a hint to look at a run; the run row decides whether work happens.
- Redis in Compose runs without persistence and with `maxmemory-policy noeviction` (required by BullMQ). Every Redis restart is therefore a `FLUSHALL`, which keeps the recovery path exercised.

## Consequences

- Losing Redis costs latency (up to one reconcile interval), never data.
- The API stays available for uploads and reviews while Redis is down; readiness depends on Postgres only.
- In production we would still enable AOF to avoid re-running work after a Redis restart; correctness does not depend on it.
- BullMQ 6 can also run on a PostgreSQL backend, which would remove the two-store problem. The brief asks for Redis, so we keep Redis and make it disposable instead.
