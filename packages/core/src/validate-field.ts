import type { DocumentType } from './document-types.ts';
import { collapseWhitespace, containsNormalised, locateQuote } from './evidence.ts';
import { fieldsFor, type FieldDefinition, type FieldType } from './field-catalogue.ts';
import { normaliseValue, type CanonicalValue } from './normalise.ts';

/** Why an expected field has no trusted value. Mirrors the `gap_reason` database enum. */
export const GAP_REASONS = [
  'missing_from_response',
  'not_found',
  'quote_not_in_text',
  'raw_not_in_quote',
  'unparseable_value',
] as const;

export type GapReason = (typeof GAP_REASONS)[number];

/** What the model returns for one field (the structured-output schema is built from this in Step 2). */
export interface ModelFieldOutput {
  readonly status: 'found' | 'not_found';
  /** The value exactly as written in the document. */
  readonly raw: string | null;
  /** The shortest passage containing the label and the value. */
  readonly quote: string | null;
  /** The model's explanation, used when the field is not found. */
  readonly note: string | null;
}

export interface FoundField {
  readonly kind: 'found';
  readonly fieldKey: string;
  readonly fieldType: FieldType;
  readonly value: CanonicalValue;
  readonly raw: string;
  /** The passage exactly as it appears in the parsed text (original whitespace). */
  readonly quote: string;
  readonly quoteStart: number;
  readonly quoteEnd: number;
  readonly quoteOccurrences: number;
}

export interface GapField {
  readonly kind: 'gap';
  readonly fieldKey: string;
  readonly fieldType: FieldType;
  readonly reason: GapReason;
  readonly detail: string | null;
  /** What the model claimed, when its evidence was rejected. */
  readonly rejectedQuote: string | null;
  readonly rejectedRaw: string | null;
}

export type ValidatedField = FoundField | GapField;

/**
 * Checks one model output against the parsed text of the version it was extracted from
 * (ADR 0006). Order: missing, not found, quote verbatim in text, raw inside quote, normalisable.
 */
export function validateField(
  definition: FieldDefinition,
  output: ModelFieldOutput | undefined,
  parsedText: string,
): ValidatedField {
  const gap = (
    reason: GapReason,
    detail: string | null,
    rejected: { quote: string | null; raw: string | null } = { quote: null, raw: null },
  ): GapField => ({
    kind: 'gap',
    fieldKey: definition.key,
    fieldType: definition.type,
    reason,
    detail,
    rejectedQuote: rejected.quote,
    rejectedRaw: rejected.raw,
  });

  if (output === undefined) {
    return gap('missing_from_response', 'The model response did not include this field.');
  }
  if (output.status === 'not_found') {
    return gap(
      'not_found',
      output.note ?? 'The model reported that the document does not state this field.',
    );
  }

  const rejected = { quote: output.quote, raw: output.raw };
  const location = output.quote === null ? null : locateQuote(parsedText, output.quote);
  if (location === null) {
    const detail =
      output.quote === null || collapseWhitespace(output.quote) === ''
        ? 'The model gave no quote for this value.'
        : 'The quoted passage does not appear in the document text.';
    return gap('quote_not_in_text', detail, rejected);
  }

  const quote = parsedText.slice(location.start, location.end);
  if (output.raw === null || !containsNormalised(quote, output.raw)) {
    const detail =
      output.raw === null || collapseWhitespace(output.raw) === ''
        ? 'The model gave no value text.'
        : 'The value does not appear inside the quoted passage.';
    return gap('raw_not_in_quote', detail, rejected);
  }

  const raw = collapseWhitespace(output.raw);
  const normalised = normaliseValue(definition.type, raw);
  if (!normalised.ok) return gap('unparseable_value', normalised.reason, rejected);

  return {
    kind: 'found',
    fieldKey: definition.key,
    fieldType: definition.type,
    value: normalised.value,
    raw,
    quote,
    quoteStart: location.start,
    quoteEnd: location.end,
    quoteOccurrences: location.occurrences,
  };
}

/** Validates the model's output for every expected field of a document type, in catalogue order. */
export function validateExtraction(
  documentType: DocumentType,
  outputs: Readonly<Record<string, ModelFieldOutput | undefined>>,
  parsedText: string,
): ValidatedField[] {
  return fieldsFor(documentType).map((definition) =>
    validateField(definition, outputs[definition.key], parsedText),
  );
}
