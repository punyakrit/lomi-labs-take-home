# 0007. Reviews are append-only records beside values

Date: 2026-11-27 · Status: Accepted (concurrency added by [0017](0017-review-optimistic-concurrency-and-replay.md))

## Context

The brief leaves open whether a correction replaces the value or lives beside it. Provenance matters more than convenience: we must always be able to say what the model extracted, from which passage, and what a human decided.

## Decision

- A review is a row on `review`: `approve`, or `correct` with a canonical value (validated by the same type rules as extraction) and an optional note.
- Extracted values are never updated. The effective value shown to users is the latest correction if any, else the extracted value.
- Reviews are append-only; the latest one is effective. Changing your mind adds a row.
- A carried-over review is a new row with `origin = carried_over` and `carried_from_review_id` pointing at the review it copies.
- Review state per value: `pending` (no review), `approved`, `corrected`, `carried_over` (effective review was carried). These are the four progress counts.
- Reviews are accepted only for values of the document's newest version (`409 VERSION_NOT_CURRENT` otherwise). Approving a gap confirms the field is absent; correcting a gap supplies a value without document evidence, which the UI labels as reviewer-supplied.

## Consequences

- Full audit trail at no extra cost; the API and UI share one model (annotation beside the value).
- Reads need "latest review per value", served by an index on `(value_id, created_at desc)`.
- No reviewer identity yet (auth is a non-goal); a `reviewed_by` column is the obvious next step.
