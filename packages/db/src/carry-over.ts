import {
  decideCarryOver,
  type BaselineValue,
  type CarryOverDecision,
  type Comparison,
  type ValidatedField,
} from '@lomi/core';

import { Prisma } from './generated/prisma/client.ts';
import { readCanonicalValue, toJson } from './stored-values.ts';

/**
 * Carry-over for an extraction commit (ADR 0008), run inside the fenced commit transaction. The
 * decision is the pure rule in @lomi/core; this module loads its inputs and writes its result.
 *
 * Consistency: the baseline cannot change under us. Its run is terminal (older runs were
 * superseded when this version was uploaded, and retries apply only to the current version), and
 * its reviews are frozen (reviews need the version to be current, checked under a lock on the
 * document row, which the upload of this version updated).
 */

export interface CarryOverSummary {
  readonly baselineVersionNumber: number | null;
  readonly carriedOver: number;
  readonly comparisons: Readonly<Record<Comparison, number>>;
}

interface SourceReview {
  readonly action: 'approve' | 'correct';
  readonly correctedValue: Prisma.JsonValue;
  readonly note: string | null;
}

interface Baseline {
  readonly number: number;
  readonly values: BaselineValue[];
  /** Effective reviews of the baseline values, by review id. */
  readonly reviews: ReadonlyMap<string, SourceReview>;
}

/** The newest older version of the document with an extracted run, with effective reviews. */
async function loadBaseline(
  tx: Prisma.TransactionClient,
  documentId: string,
  number: number,
): Promise<Baseline | null> {
  const version = await tx.documentVersion.findFirst({
    where: { documentId, number: { lt: number }, runs: { some: { status: 'extracted' } } },
    orderBy: { number: 'desc' },
    select: {
      number: true,
      values: {
        select: {
          id: true,
          fieldKey: true,
          value: true,
          quote: true,
          gapReason: true,
          reviews: {
            orderBy: { sequence: 'desc' },
            take: 1,
            select: { id: true, action: true, correctedValue: true, note: true },
          },
        },
      },
    },
  });
  if (version === null) return null;

  const reviews = new Map<string, SourceReview>();
  const values = version.values.map((value): BaselineValue => {
    const review = value.reviews[0];
    if (review !== undefined) reviews.set(review.id, review);
    const isFound = value.gapReason === null && value.quote !== null;
    return {
      id: value.id,
      fieldKey: value.fieldKey,
      found: isFound ? { value: readCanonicalValue(value.value), quote: value.quote ?? '' } : null,
      effectiveReviewId: review?.id ?? null,
    };
  });
  return { number: version.number, values, reviews };
}

/** Inserts the version's values with their comparison and link, then the carried reviews. */
export async function insertValuesWithCarryOver(
  tx: Prisma.TransactionClient,
  input: {
    readonly runId: string;
    readonly versionId: string;
    readonly values: readonly ValidatedField[];
  },
): Promise<CarryOverSummary> {
  const version = await tx.documentVersion.findUniqueOrThrow({
    where: { id: input.versionId },
    select: { documentId: true, number: true, parsedText: true },
  });
  if (version.parsedText === null) {
    throw new Error(`Version ${input.versionId} has no parsed text to compare evidence against`);
  }
  const baseline = await loadBaseline(tx, version.documentId, version.number);
  const decisions = decideCarryOver({
    current: input.values,
    baseline: baseline?.values ?? null,
    text: version.parsedText,
  });
  const decisionFor = new Map(decisions.map((decision) => [decision.fieldKey, decision]));

  const inserted = await tx.extractedValue.createManyAndReturn({
    data: input.values.map((field) =>
      valueRow(input.runId, input.versionId, field, decisionFor.get(field.fieldKey)),
    ),
    select: { id: true, fieldKey: true },
  });
  const insertedId = new Map(inserted.map((value) => [value.fieldKey, value.id]));

  const carried = decisions.flatMap((decision) => {
    const source =
      decision.carryReviewId === null ? undefined : baseline?.reviews.get(decision.carryReviewId);
    const valueId = insertedId.get(decision.fieldKey);
    if (source === undefined || valueId === undefined) return [];
    return [
      {
        valueId,
        action: source.action,
        // SQL NULL for an approval: JSON null would violate review_correction_has_value_check.
        correctedValue:
          source.correctedValue === null ? Prisma.DbNull : toJson(source.correctedValue),
        note: source.note,
        origin: 'carried_over' as const,
        carriedFromReviewId: decision.carryReviewId,
        // The first review of a new value: based on no earlier review.
        basedOnSequence: 0n,
      },
    ];
  });
  if (carried.length > 0) await tx.review.createMany({ data: carried });

  const comparisons: Record<Comparison, number> = {
    new: 0,
    unchanged: 0,
    changed: 0,
    not_comparable: 0,
  };
  for (const decision of decisions) comparisons[decision.comparison] += 1;
  return {
    baselineVersionNumber: baseline?.number ?? null,
    carriedOver: carried.length,
    comparisons,
  };
}

function valueRow(
  runId: string,
  versionId: string,
  field: ValidatedField,
  decision: CarryOverDecision | undefined,
) {
  const common = {
    runId,
    versionId,
    fieldKey: field.fieldKey,
    fieldType: field.fieldType,
    comparison: decision?.comparison ?? 'new',
    previousValueId: decision?.previousValueId ?? null,
  };
  if (field.kind === 'found') {
    return {
      ...common,
      value: toJson(field.value),
      raw: field.raw,
      quote: field.quote,
      quoteStart: field.quoteStart,
      quoteEnd: field.quoteEnd,
      quoteOccurrences: field.quoteOccurrences,
    };
  }
  return {
    ...common,
    value: Prisma.DbNull,
    gapReason: field.reason,
    gapDetail: field.detail,
    rejectedQuote: field.rejectedQuote,
    rejectedRaw: field.rejectedRaw,
  };
}
