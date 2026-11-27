import { z } from 'zod';

import {
  canonicalValueSchema,
  documentStatusSchema,
  progressSchema,
  valueSchema,
} from './documents.ts';
import { problemSchema } from './problem.ts';

/**
 * The correction rule the API applies (packages/core), re-exported so the web app validates a
 * correction with the same function before sending it, without importing the domain package.
 */
export { MAX_CORRECTION_LENGTH, validateCorrection } from '@lomi/core';
export type { CanonicalValue, FieldType } from '@lomi/core';

// ---------------------------------------------------------------------------------------------
// Requests

/** Path parameters of `POST /values/:id/review`. */
export const valueParamsSchema = z.object({ id: z.uuid() });

const note = z.string().max(2000).nullable().optional().meta({
  description: 'Optional reviewer note. Trimmed; empty means none.',
});

/**
 * Optimistic concurrency (ADR 0017): the `sequence` of the value's current review as the client
 * last saw it (`review.current.sequence`), or null if it saw the value unreviewed. Required, so a
 * client always states what it based its decision on.
 */
const expectedSequence = z.int().nonnegative().nullable().meta({
  description:
    'The sequence of review.current as last seen, or null if the value had no review. A stale value is rejected with 409 REVIEW_CONFLICT; repeating an identical request is a replay and writes nothing.',
});

/** Body of `POST /values/:id/review`. */
export const reviewRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), note, expectedSequence }),
  z.strictObject({
    action: z.literal('correct'),
    value: canonicalValueSchema.meta({
      description:
        'The corrected value in canonical form for the field type: yyyy-mm-dd for dates, a plain decimal string for numbers and percentages, { amount, currency } for money, text for strings.',
    }),
    note,
    expectedSequence,
  }),
]);

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Responses

/** One value with the version it belongs to: the response of `POST /values/:id/review`. */
export const reviewedValueSchema = valueSchema.extend({
  documentId: z.uuid(),
  versionNumber: z.int().positive(),
  isCurrent: z.boolean(),
});

/** `GET /documents/:id/progress`: review progress of the current version. */
export const documentProgressSchema = progressSchema.extend({
  documentId: z.uuid(),
  versionNumber: z.int().positive(),
  status: documentStatusSchema,
});

/** 409 REVIEW_CONFLICT: the problem details carry the value as it is now. */
export const reviewConflictSchema = problemSchema.extend({
  code: z.literal('REVIEW_CONFLICT'),
  value: reviewedValueSchema,
});

export type ReviewedValue = z.infer<typeof reviewedValueSchema>;
export type DocumentProgress = z.infer<typeof documentProgressSchema>;
export type ReviewConflict = z.infer<typeof reviewConflictSchema>;
