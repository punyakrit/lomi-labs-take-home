# 0009. Supersede older runs when a new version arrives

Date: 2026-11-27 · Status: Accepted

## Context

A new version can arrive while the previous one is still extracting; the brief asks us to choose reject, queue or supersede. The initial plan was to let the older run finish and mark it superseded when it settles. That leaves the carry-over baseline dependent on which worker finishes first, and spends an LLM call on a version nobody will review.

## Decision

- Uploading version N+1 makes it the current version immediately.
- In the same transaction, every `queued` or `extracting` run of older versions of that document becomes `superseded` (terminal).
- A worker still processing an older run is fenced out: its heartbeat aborts the LLM call, or its commit matches nothing and rolls back. Its attempt is logged as `superseded`.
- Carry-over for N+1 uses the newest older version with an `extracted` run, which cannot change once N+1 exists.
- Superseded versions keep their PDF, run history and (if any) values, and stay queryable.
- Retry is allowed only on the current version.

## Consequences

- Deterministic baseline, no ordering race, no wasted calls for queued runs.
- An in-flight call for the old version is wasted (bounded by one call).
- If the newest version fails permanently, the reviewer retries it or uploads another version; older versions are read-only history.
- Uploads for the same document serialise on the document row's version counter; two simultaneous uploads become N+1 and N+2.
