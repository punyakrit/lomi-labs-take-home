# 0015. Database-enforced invariants: partial indexes in the schema, constraints and triggers in SQL

Date: 2026-11-27 · Status: Accepted (Step 1)

## Context

ADR 0005 relies on two partial unique indexes on `extraction_run` (one active run and one extracted run per version). The plan was to hand-write them in migration SQL, because older Prisma versions could not express partial indexes. Several other invariants (a value is either found with evidence or a gap; extracted values and reviews are never changed; `parsed_text` is written once) were enforced only in application code.

Checked on 2026-11-27 with Prisma 7.10.1:

- Prisma 7 supports partial indexes behind the `partialIndexes` preview feature: `@@unique([...], where: raw("..."))`, with migration and introspection support for PostgreSQL (Prisma docs, "Indexes").
- Prisma compares the raw predicate text with what Postgres stores. `status IN ('queued', 'extracting')` is stored as `status = ANY (ARRAY['queued'::run_status, 'extracting'::run_status])`, so writing the natural form made `prisma migrate diff` propose dropping and recreating the index on every migration. An index that exists only in hand-written SQL is likewise reported as one to drop.
- Prisma's schema language has no CHECK constraints or triggers, and `migrate diff` ignores them (verified: an empty diff with both present).

## Decision

- The two partial unique indexes are declared in `schema.prisma` with the `partialIndexes` preview feature, with predicates written in Postgres's canonical form, so the schema stays the single source of truth and the diff stays empty.
- Everything Prisma cannot express is hand-written at the end of the migration: CHECK constraints for row consistency (a found value has raw, quote and offsets; a failed run has a reason; an extracting run has a lease; terminal runs have `finished_at`; a correction has a value; a carried review has a source), and triggers that reject `UPDATE`/`DELETE` on `extracted_value`, `review` and `version_file`, changes to a version's identity, and a second write of `parsed_text`.
- `review.sequence` (a database sequence) defines "latest review". Timestamps cannot: `CURRENT_TIMESTAMP` is the transaction start time at millisecond precision, and UUIDv7 does not order ties.
- Integration tests assert the index definitions, each constraint and trigger, and run `prisma migrate diff` between the migrated test database and the schema, failing on any drift.

## Consequences

- Invariants hold even against hand-written SQL or a future bug, not only through the application.
- We depend on a Prisma preview feature. Prisma is pinned, and the drift test fails if a Prisma upgrade changes how the predicate is compared.
- Tests clean up with `TRUNCATE`, which does not fire row triggers; production code never deletes these rows.
- Deviation from the Step 1 instruction ("partial unique indexes as hand-written migration SQL"): declaring them in the schema is what keeps them from being dropped by a later migration.
