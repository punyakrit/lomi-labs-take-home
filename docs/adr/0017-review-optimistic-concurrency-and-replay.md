# 0017. Reviews: optimistic concurrency on the review sequence, replay by content

Date: 2026-11-27 · Status: Accepted

## Context

Two people can look at the same value and decide differently; one person can double-click. Reviews are append-only ([ADR 0007](0007-reviews-are-append-only-records-beside-values.md)), so "last write wins" would silently bury a decision made on information the second reviewer never saw. A double click must not append a second row. There is no authentication, so requests cannot be told apart by user, and there is no idempotency-key header in the brief's API.

## Decision

- The client sends `expectedSequence`: the `sequence` of the value's effective review as it last saw it (`review.current.sequence`), or `null` if it saw the value unreviewed. It is required, so every review states what it was based on.
- The review is stored with `based_on_sequence` (0 for none). In one transaction the value row is locked (`FOR UPDATE`) and the latest review read after the lock:
  - latest sequence equals the expected one: append, `201`;
  - otherwise, if the latest review is a reviewer review based on the same expected sequence with the same canonical content (action, corrected value, note): a replay, nothing is written, `200` with the value;
  - otherwise: `409 REVIEW_CONFLICT`, with the value as it is now in the problem details.
- The document row is share-locked in the same statement. Uploading a version updates that row, so an upload and a review of the previous version serialise: either the review commits first (and is part of the baseline the next commit reads), or it sees the newer version and answers `409 VERSION_NOT_CURRENT`.
- A unique index on `(value_id, based_on_sequence)` backs the check in the database: two reviews of one value can never be based on the same state, even if code bypassed the lock. A CHECK keeps `based_on_sequence` below the review's own sequence. Carried-over reviews are the first review of a new value and use 0.

## Consequences

- Stale decisions are rejected with enough information for the UI to show what changed and let the reviewer decide again.
- A double click, a retried request after a network timeout, or two reviewers making the identical decision on the same state all end in one row, which is the correct outcome in each case.
- Content-based replay detection needs no extra column or header. Its limit: a reviewer who deliberately repeats an identical review gets `200` and no new row, which loses nothing.
- The value lock serialises reviews per value only; reviews of different values never wait for each other.
- Sequences are `BIGINT` in Postgres and JSON numbers in the API; the API refuses to send one beyond 2^53 rather than round it.
