# 0008. Carry-over rule

Date: 2026-11-27 · Status: Accepted

## Context

When version N is extracted, reviews from the previous version should survive for values whose evidence did not change, and only those. The rule must survive text moving around and the model picking a different but equivalent quote. The fixture invoice v2 changes the due date and total and nothing else extracted.

## Decision

Baseline = newest older version with an `extracted` run. For each field, with `prev` from the baseline and `cur` from version N:

- **Unchanged** when both are found, their canonical _extracted_ values are equal, and `prev.quote` (whitespace-normalised) occurs anywhere in version N's normalised text. If `prev` has an effective review, copy it to `cur` as `carried_over`.
- **Not comparable** when either side is a gap: pending. A gap has no evidence to anchor on.
- **Changed** otherwise: pending.
- `cur.previous_value_id = prev.id` in every case, so the UI shows the previous value and review.

## Consequences

- Insertions, deletions and reflow elsewhere in the document do not reset reviews (location-independent check).
- Equivalent quotes are tolerated because the old quote is tested against the new text, not against the new quote.
- Corrections carry over when the extraction and evidence are unchanged.
- Short quotes can survive in unrelated text; value equality still has to hold and the prompt asks for label-plus-value lines. Accepted, documented, and covered by tests.
- Gaps are re-confirmed after every revision. Conservative; costs one click per gap.
