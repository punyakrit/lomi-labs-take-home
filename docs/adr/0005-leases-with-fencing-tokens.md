# 0005. Leases with fencing tokens; retry budget in Postgres

Date: 2026-11-27 · Status: Accepted

## Context

The same run can be delivered twice: BullMQ's stalled-job recovery, a reconciler re-add after `FLUSHALL`, a slow worker whose lease expired. Extracting a version twice must not duplicate values, and a worker that lost ownership must not overwrite the winner. Retries must be bounded even if Redis forgets how many attempts it made.

## Decision

- **Claim**: one guarded `UPDATE` sets `status = extracting`, increments `attempt_count`, stores a new attempt id in `current_attempt_id` and sets `lease_expires_at = now() + 30 s`. It matches only `queued` runs, or `extracting` runs with an expired lease, with `attempt_count < max_attempts`. Database time is used for leases.
- **Heartbeat** every 10 s extends the lease, matching `current_attempt_id`. No match means the lease was lost or the run was superseded: abort the LLM call.
- **Commit** (values, carried reviews, final status, attempt log) is one transaction whose first statement matches `status = extracting AND current_attempt_id = :attempt`. No match: roll back and record the attempt as `lease_lost` or `superseded`.
- **Constraints as the last line**: unique `(version_id, field_key)`; partial unique indexes allowing one active run and one extracted run per version.
- **Retry budget**: `max_attempts = 3` stored on the run and enforced by the claim. BullMQ provides backoff timing only.
- **Graceful shutdown** releases the lease (`extracting` back to `queued`) for any job that cannot finish within the grace period.

## Consequences

- Duplicates are harmless at every layer; tests can call the processor twice, concurrently, and assert one value set.
- A crash costs at most one repeated LLM call.
- Raw SQL is used where Prisma cannot express `now()` in a guarded update; those statements live in `packages/db` with integration tests.
