# 0012. UI polls while work is active

Date: 2026-11-27 · Status: Accepted

## Context

The UI must show extraction status while it runs. Options: polling, server-sent events, websockets, manual refresh. Extraction takes seconds; there are a few reviewers.

## Decision

The list and detail views poll every 2 s while any visible document is `queued` or `extracting`, and stop when everything is settled. Mutations (review, retry, upload) refetch the affected document immediately.

## Consequences

- No connection management, no pub/sub between worker and API, nothing extra to keep consistent: the UI reads the same Postgres state as everything else.
- Load is negligible at this scale. At many concurrent viewers, add ETags (304s) first, then server-sent events.
