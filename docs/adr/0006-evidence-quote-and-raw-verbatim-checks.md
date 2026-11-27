# 0006. Evidence: verbatim quote and raw checks, normalisation in code

Date: 2026-11-27 · Status: Accepted

## Context

Every value must carry evidence that appears verbatim in the parsed text of its version; otherwise it becomes a gap. A verbatim quote alone does not prove the value: the model can quote a real line and report a value from somewhere else, or normalise wrongly (dates, currency). Carry-over also needs reliable value equality.

## Decision

The model returns, per field: `status` (`found` / `not_found`), `raw` (the value exactly as written) and `quote` (shortest passage with label and value). Validation, all pure functions in `packages/core`:

1. Missing field: gap `missing_from_response`. `not_found`: gap `not_found` with the model's note.
2. `quote` must occur in the version's `parsed_text` after whitespace normalisation only (runs of Unicode whitespace become one space; exact, case-sensitive). Else gap `quote_not_in_text`; the rejected quote is stored.
3. `raw` must occur in the normalised quote. Else gap `raw_not_in_quote`.
4. Our code normalises `raw` per field type (string, date, money, number, percent) into a canonical JSON value. Ambiguous or unparseable input: gap `unparseable_value`.
5. Store the value with the quote's start/end offsets in the original text and its occurrence count.

## Consequences

- The model can only report strings that literally exist in the document, inside the passage it cites.
- Normalisation is deterministic and unit-tested, so equality for carry-over is exact.
- Some values a human would accept become gaps (for example a date written only as `03/04/2025`). A reviewer corrects them; we prefer a visible gap to a silent guess.
- Rejected quotes are kept so a reviewer can see what the model claimed and why it was refused.
