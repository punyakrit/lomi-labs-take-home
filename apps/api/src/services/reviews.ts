import type { DocumentProgress, ReviewedValue, ReviewRequest } from '@lomi/contracts';
import { getProgress, getValue, reviewValue, type PrismaClient } from '@lomi/db';

import { toDocumentProgress, toReviewedValue } from './mappers.ts';

export type ReviewOutcome =
  | { readonly kind: 'created'; readonly value: ReviewedValue }
  | { readonly kind: 'replayed'; readonly value: ReviewedValue }
  /** The value as it is now, so the client can show what changed. */
  | { readonly kind: 'conflict'; readonly value: ReviewedValue }
  | {
      readonly kind: 'not_current';
      readonly versionNumber: number;
      readonly currentVersionNumber: number;
    }
  | { readonly kind: 'invalid_value'; readonly reason: string }
  | { readonly kind: 'missing' };

export interface ReviewService {
  /** Appends a review (ADR 0007) with optimistic concurrency and replay detection (ADR 0017). */
  review(valueId: string, request: ReviewRequest): Promise<ReviewOutcome>;
  /** Review progress of the document's current version, or null for an unknown document. */
  progress(documentId: string): Promise<DocumentProgress | null>;
}

export function createReviewService(deps: { db: PrismaClient }): ReviewService {
  const { db } = deps;

  async function readValue(valueId: string): Promise<ReviewedValue> {
    const value = await getValue(db, valueId);
    // Values are never deleted (a trigger forbids it), so one we just reviewed exists.
    if (value === null) throw new Error(`Value ${valueId} disappeared after review`);
    return toReviewedValue(value);
  }

  return {
    async review(valueId, request) {
      const result = await reviewValue(db, {
        valueId,
        expectedSequence:
          request.expectedSequence === null ? null : BigInt(request.expectedSequence),
        review:
          request.action === 'approve'
            ? { action: 'approve', note: request.note ?? null }
            : { action: 'correct', value: request.value, note: request.note ?? null },
      });
      if (result.kind === 'created' || result.kind === 'replayed' || result.kind === 'conflict') {
        return { kind: result.kind, value: await readValue(valueId) };
      }
      return result;
    },

    async progress(documentId) {
      const record = await getProgress(db, documentId);
      return record === null ? null : toDocumentProgress(record);
    },
  };
}
