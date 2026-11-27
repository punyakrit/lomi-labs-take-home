import {
  COMPARISONS,
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  FIELD_TYPES,
  GAP_REASONS,
  REVIEW_ACTIONS,
  REVIEW_ORIGINS,
  REVIEW_STATES,
  RUN_STATUSES,
} from '@lomi/core';
import { z } from 'zod';

export const documentTypeSchema = z.enum(DOCUMENT_TYPES);
export const runStatusSchema = z.enum(RUN_STATUSES);
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES);

const timestamp = z.iso.datetime({ offset: true });

// ---------------------------------------------------------------------------------------------
// Requests

/** Non-file fields of `POST /documents` (multipart). The file part is named `file`. */
export const createDocumentFieldsSchema = z.object({
  type: documentTypeSchema,
  title: z.string().trim().min(1).max(200).optional(),
});

export type CreateDocumentFields = z.infer<typeof createDocumentFieldsSchema>;

export const documentParamsSchema = z.object({ id: z.uuid() });

export const versionParamsSchema = z.object({
  id: z.uuid(),
  number: z.coerce.number().int().positive(),
});

// ---------------------------------------------------------------------------------------------
// Responses

export const moneyValueSchema = z.object({ amount: z.string(), currency: z.string().nullable() });

/** Canonical values (packages/core normalise.ts): a string, or money. */
export const canonicalValueSchema = z.union([z.string(), moneyValueSchema]);

/** One claim of a run by a worker, with its model call metrics (the full log stays in Postgres). */
export const attemptSchema = z.object({
  number: z.int().positive(),
  outcome: z
    .enum(['succeeded', 'retryable_error', 'failed', 'lease_lost', 'superseded', 'released'])
    .nullable(),
  model: z.string().nullable(),
  stopReason: z.string().nullable(),
  inputTokens: z.int().nonnegative().nullable(),
  outputTokens: z.int().nonnegative().nullable(),
  latencyMs: z.int().nonnegative().nullable(),
  error: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
});

export const runSchema = z.object({
  id: z.uuid(),
  status: runStatusSchema,
  trigger: z.enum(['upload', 'seed', 'retry']),
  /** Attempts counted against the budget, and the budget. */
  attempts: z.object({ made: z.int().nonnegative(), max: z.int().positive() }),
  failure: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
  lastError: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
  /** When a run waiting after a retryable error will be tried again. */
  retryAt: timestamp.nullable(),
  /** A failed run can be retried from the newest version (POST /documents/:id/retry). */
  retryable: z.boolean(),
  queuedAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  attemptLog: z.array(attemptSchema),
});

export const reviewSchema = z.object({
  id: z.uuid(),
  /** Global insertion order; the latest per value is effective. Send it back as expectedSequence. */
  sequence: z.int().positive(),
  action: z.enum(REVIEW_ACTIONS),
  correctedValue: canonicalValueSchema.nullable(),
  note: z.string().nullable(),
  origin: z.enum(REVIEW_ORIGINS),
  carriedFromReviewId: z.uuid().nullable(),
  createdAt: timestamp,
});

export const progressSchema = z.object({
  pending: z.int().nonnegative(),
  approved: z.int().nonnegative(),
  corrected: z.int().nonnegative(),
  carriedOver: z.int().nonnegative(),
  total: z.int().nonnegative(),
});

/** One extracted field (DESIGN section 6). Corrections live beside the value (ADR 0007). */
export const valueSchema = z.object({
  id: z.uuid(),
  field: z.string(),
  type: z.enum(FIELD_TYPES),
  label: z.string(),
  status: z.enum(['found', 'gap']),
  value: canonicalValueSchema.nullable(),
  /** The correction if the latest review corrected it, otherwise the extracted value. */
  effectiveValue: canonicalValueSchema.nullable(),
  raw: z.string().nullable(),
  evidence: z
    .object({
      quote: z.string(),
      start: z.int().nonnegative(),
      end: z.int().positive(),
      occurrences: z.int().positive(),
    })
    .nullable(),
  gap: z
    .object({
      reason: z.enum(GAP_REASONS),
      detail: z.string().nullable(),
      rejectedQuote: z.string().nullable(),
      rejectedRaw: z.string().nullable(),
    })
    .nullable(),
  review: z.object({ state: z.enum(REVIEW_STATES), current: reviewSchema.nullable() }),
  comparison: z.enum(COMPARISONS),
  previous: z
    .object({
      versionNumber: z.int().positive(),
      value: canonicalValueSchema.nullable(),
      raw: z.string().nullable(),
      quote: z.string().nullable(),
      gapReason: z.enum(GAP_REASONS).nullable(),
      review: reviewSchema.nullable(),
    })
    .nullable(),
});

export const versionSummarySchema = z.object({
  id: z.uuid(),
  number: z.int().positive(),
  fileName: z.string(),
  sizeBytes: z.int().positive(),
  createdAt: timestamp,
  run: runSchema.nullable(),
});

/** `GET /documents/:id/versions/:number`: any version, read-only, with its parsed text. */
export const versionDetailSchema = versionSummarySchema.extend({
  documentId: z.uuid(),
  status: runStatusSchema,
  parser: z.string().nullable(),
  /** Parsed text the evidence offsets point into; null until the first run has parsed the PDF. */
  text: z.string().nullable(),
  values: z.array(valueSchema),
  progress: progressSchema,
});

/** `GET /documents` item. */
export const documentSummarySchema = z.object({
  id: z.uuid(),
  type: documentTypeSchema,
  title: z.string(),
  status: documentStatusSchema,
  currentVersion: z.object({ id: z.uuid(), number: z.int().positive(), createdAt: timestamp }),
  progress: progressSchema,
  /** Why the current version's latest run failed, when it did (shown with a retry). */
  failure: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const documentListSchema = z.object({ documents: z.array(documentSummarySchema) });

/** `GET /documents/:id` and the body of both upload endpoints. */
export const documentDetailSchema = z.object({
  id: z.uuid(),
  type: documentTypeSchema,
  title: z.string(),
  status: documentStatusSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
  currentVersion: versionDetailSchema.omit({ text: true }),
  /** Every version, newest first. Older versions stay queryable (brief, section 3). */
  versions: z.array(versionSummarySchema),
});

export type DocumentStatus = z.infer<typeof documentStatusSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;
export type Run = z.infer<typeof runSchema>;
export type Attempt = z.infer<typeof attemptSchema>;
export type Review = z.infer<typeof reviewSchema>;
export type Value = z.infer<typeof valueSchema>;
export type Progress = z.infer<typeof progressSchema>;
export type VersionSummary = z.infer<typeof versionSummarySchema>;
export type VersionDetail = z.infer<typeof versionDetailSchema>;
export type DocumentSummary = z.infer<typeof documentSummarySchema>;
export type DocumentList = z.infer<typeof documentListSchema>;
export type DocumentDetail = z.infer<typeof documentDetailSchema>;
