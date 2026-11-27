import { collapseWhitespace, normaliseWhitespace } from './evidence.ts';
import { canonicalEquals, type CanonicalValue } from './normalise.ts';
import type { ValidatedField } from './validate-field.ts';

/** How a value compares with the baseline version. Mirrors the `comparison` database enum. */
export const COMPARISONS = ['new', 'unchanged', 'changed', 'not_comparable'] as const;

export type Comparison = (typeof COMPARISONS)[number];

/** A value of the baseline version, as the carry-over rule needs it. */
export interface BaselineValue {
  readonly id: string;
  readonly fieldKey: string;
  /** The extracted (not corrected) value and its quote, or null when the field was a gap. */
  readonly found: { readonly value: CanonicalValue; readonly quote: string } | null;
  /** The value's effective (latest) review, if it has one. */
  readonly effectiveReviewId: string | null;
}

export interface CarryOverDecision {
  readonly fieldKey: string;
  readonly comparison: Comparison;
  /** The baseline value for this field; set whenever the baseline has one. */
  readonly previousValueId: string | null;
  /** The baseline review to copy onto the new value as `carried_over`, if any. */
  readonly carryReviewId: string | null;
}

/**
 * The carry-over rule (ADR 0008). For each field of the new version, compared with the baseline
 * (the newest older version with an extracted run, or null when there is none):
 *
 * - `unchanged`: both found, canonical extracted values equal, and the baseline quote still occurs
 *   in the new text (whitespace-normalised). The baseline's effective review carries over.
 * - `not_comparable`: either side is a gap. Nothing carries; absence is re-confirmed.
 * - `changed`: anything else. Nothing carries.
 * - `new`: no baseline value for the field.
 *
 * The old quote is tested against the new text, never against the new quote, so moved or reflowed
 * text and a differently chosen quote do not reset a review.
 */
export function decideCarryOver(input: {
  readonly current: readonly ValidatedField[];
  readonly baseline: readonly BaselineValue[] | null;
  /** Parsed text of the new version. */
  readonly text: string;
}): CarryOverDecision[] {
  const previous = new Map<string, BaselineValue>();
  for (const value of input.baseline ?? []) {
    if (previous.has(value.fieldKey)) {
      throw new Error(`Field ${value.fieldKey} has more than one baseline value`);
    }
    previous.set(value.fieldKey, value);
  }
  // Normalised once: every field's old quote is looked up in the same text.
  const text = normaliseWhitespace(input.text).text;

  return input.current.map((field) => {
    const prev = previous.get(field.fieldKey);
    if (prev === undefined) {
      return {
        fieldKey: field.fieldKey,
        comparison: 'new',
        previousValueId: null,
        carryReviewId: null,
      };
    }
    const decision = (comparison: Comparison, carryReviewId: string | null = null) => ({
      fieldKey: field.fieldKey,
      comparison,
      previousValueId: prev.id,
      carryReviewId,
    });
    if (field.kind === 'gap' || prev.found === null) return decision('not_comparable');

    const oldQuote = collapseWhitespace(prev.found.quote);
    const unchanged =
      canonicalEquals(field.value, prev.found.value) && oldQuote !== '' && text.includes(oldQuote);
    return unchanged ? decision('unchanged', prev.effectiveReviewId) : decision('changed');
  });
}
