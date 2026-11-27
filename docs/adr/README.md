# Architecture Decision Records

One record per significant decision: context, decision, consequences. Records are immutable once accepted; a change of mind is a new record that supersedes the old one.

| #                                                                    | Decision                                                                                     | Status   |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| [0001](0001-monorepo-layout-and-package-boundaries.md)               | Monorepo layout and package boundaries                                                       | Accepted |
| [0002](0002-toolchain-and-version-pins.md)                           | Toolchain and version pins                                                                   | Accepted |
| [0003](0003-postgres-is-the-system-of-record-redis-is-disposable.md) | Postgres is the system of record, Redis is disposable                                        | Accepted |
| [0004](0004-run-row-is-the-outbox-reconciler-re-enqueues.md)         | The run row is the outbox; a reconciler re-enqueues                                          | Accepted |
| [0005](0005-leases-with-fencing-tokens.md)                           | Leases with fencing tokens; retry budget in Postgres                                         | Accepted |
| [0006](0006-evidence-quote-and-raw-verbatim-checks.md)               | Evidence: verbatim quote and raw checks, normalisation in code                               | Accepted |
| [0007](0007-reviews-are-append-only-records-beside-values.md)        | Reviews are append-only records beside values                                                | Accepted |
| [0008](0008-carry-over-rule.md)                                      | Carry-over rule                                                                              | Accepted |
| [0009](0009-supersede-older-runs-when-a-new-version-arrives.md)      | Supersede older runs when a new version arrives                                              | Accepted |
| [0010](0010-parse-in-the-worker-store-text-once.md)                  | Parse in the worker; store parsed text once per version                                      | Accepted |
| [0011](0011-llm-structured-output-and-attempt-log.md)                | LLM call: structured output, per-attempt log                                                 | Accepted |
| [0012](0012-ui-polls-while-work-is-active.md)                        | UI polls while work is active                                                                | Accepted |
| [0013](0013-pdf-text-extraction-with-unpdf.md)                       | PDF text extraction with unpdf                                                               | Accepted |
| [0014](0014-web-talks-to-api-through-same-origin-proxy.md)           | Web talks to the API through a same-origin proxy                                             | Accepted |
| [0015](0015-database-enforced-invariants.md)                         | Database-enforced invariants: partial indexes in the schema, constraints and triggers in SQL | Accepted |
| [0016](0016-default-model-claude-sonnet-5-5.md)                      | Default model: Claude Sonnet 5.5 at effort low                                               | Accepted |
| [0017](0017-review-optimistic-concurrency-and-replay.md)             | Reviews: optimistic concurrency on the review sequence, replay by content                    | Accepted |
| [0018](0018-openapi-generated-from-the-contracts.md)                 | OpenAPI 3.1 generated from the contracts, served with a local docs page                      | Accepted |
| [0019](0019-review-ui.md)                                            | Review UI: client data through the proxy, state-only colour, pinned versions                 | Accepted |
| [0020](0020-abuse-protection-for-a-public-demo.md)                   | Abuse protection for a public demo: per-IP rate limits, trusted proxies, daily LLM cap       | Accepted |

Template:

```markdown
# NNNN. Title

Date: YYYY-MM-DD · Status: Proposed | Accepted | Superseded by NNNN

## Context

## Decision

## Consequences
```
