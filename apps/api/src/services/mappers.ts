import {
  canonicalValueSchema,
  type DocumentDetail,
  type DocumentProgress,
  type DocumentSummary,
  type Review,
  type ReviewedValue,
  type Run,
  type Value,
  type VersionDetail,
  type VersionSummary,
} from '@lomi/contracts';
import { documentStatus, fieldsFor, reviewState, summariseProgress } from '@lomi/core';
import type {
  DocumentDetailRecord,
  DocumentListItemRecord,
  ProgressRecord,
  ReviewRecord,
  RunRecord,
  ValueDetailRecord,
  ValueRecord,
  VersionDetailRecord,
  VersionSummaryRecord,
} from '@lomi/db';

/** Maps database read models to the HTTP contracts in @lomi/contracts. */

const iso = (date: Date) => date.toISOString();
const isoOrNull = (date: Date | null) => (date === null ? null : date.toISOString());

function canonical(json: unknown) {
  return json === null ? null : canonicalValueSchema.parse(json);
}

/** `isCurrent`: the run belongs to the newest version, the only one that can be retried. */
export function toRun(run: RunRecord, { isCurrent }: { isCurrent: boolean }): Run {
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    attempts: { made: run.attemptCount, max: run.maxAttempts },
    failure:
      run.failureCode === null ? null : { code: run.failureCode, message: run.failureMessage },
    lastError:
      run.lastErrorCode === null
        ? null
        : { code: run.lastErrorCode, message: run.lastErrorMessage },
    retryAt: isoOrNull(run.retryAt),
    retryable: isCurrent && run.status === 'failed',
    queuedAt: iso(run.queuedAt),
    startedAt: isoOrNull(run.startedAt),
    finishedAt: isoOrNull(run.finishedAt),
    attemptLog: run.attempts.map((attempt) => ({
      number: attempt.number,
      outcome: attempt.outcome,
      model: attempt.model,
      stopReason: attempt.stopReason,
      inputTokens: attempt.inputTokens,
      outputTokens: attempt.outputTokens,
      latencyMs: attempt.latencyMs,
      error:
        attempt.errorCode === null
          ? null
          : { code: attempt.errorCode, message: attempt.errorMessage },
      startedAt: iso(attempt.startedAt),
      finishedAt: isoOrNull(attempt.finishedAt),
    })),
  };
}

/** Review sequences are BIGINT; JSON numbers are exact up to 2^53, far beyond any real count. */
export function toSequence(sequence: bigint): number {
  const value = Number(sequence);
  if (!Number.isSafeInteger(value))
    throw new Error(`Review sequence ${String(sequence)} overflows`);
  return value;
}

function toReview(review: ReviewRecord): Review {
  return {
    id: review.id,
    sequence: toSequence(review.sequence),
    action: review.action,
    correctedValue: canonical(review.correctedValue),
    note: review.note,
    origin: review.origin,
    carriedFromReviewId: review.carriedFromReviewId,
    createdAt: iso(review.createdAt),
  };
}

function toValue(documentType: VersionDetailRecord['documentType'], value: ValueRecord): Value {
  const label =
    fieldsFor(documentType).find((field) => field.key === value.fieldKey)?.label ?? value.fieldKey;
  const extracted = canonical(value.value);
  const review = value.latestReview === null ? null : toReview(value.latestReview);
  const isGap = value.gapReason !== null;
  return {
    id: value.id,
    field: value.fieldKey,
    type: value.fieldType,
    label,
    status: isGap ? 'gap' : 'found',
    value: extracted,
    effectiveValue: review?.action === 'correct' ? review.correctedValue : extracted,
    raw: value.raw,
    evidence:
      isGap ||
      value.quote === null ||
      value.quoteStart === null ||
      value.quoteEnd === null ||
      value.quoteOccurrences === null
        ? null
        : {
            quote: value.quote,
            start: value.quoteStart,
            end: value.quoteEnd,
            occurrences: value.quoteOccurrences,
          },
    gap:
      value.gapReason === null
        ? null
        : {
            reason: value.gapReason,
            detail: value.gapDetail,
            rejectedQuote: value.rejectedQuote,
            rejectedRaw: value.rejectedRaw,
          },
    review: { state: reviewState(value.latestReview), current: review },
    comparison: value.comparison,
    previous:
      value.previousValue === null
        ? null
        : {
            versionNumber: value.previousValue.versionNumber,
            value: canonical(value.previousValue.value),
            raw: value.previousValue.raw,
            quote: value.previousValue.quote,
            gapReason: value.previousValue.gapReason,
            review:
              value.previousValue.latestReview === null
                ? null
                : toReview(value.previousValue.latestReview),
          },
  };
}

export function toVersionSummary(
  version: VersionSummaryRecord,
  { isCurrent }: { isCurrent: boolean },
): VersionSummary {
  return {
    id: version.id,
    number: version.number,
    fileName: version.fileName,
    sizeBytes: version.sizeBytes,
    createdAt: iso(version.createdAt),
    run: version.run === null ? null : toRun(version.run, { isCurrent }),
  };
}

export function toVersionDetail(version: VersionDetailRecord): VersionDetail {
  if (version.run === null) throw new Error(`Invariant violated: version ${version.id} has no run`);
  const values = version.values.map((value) => toValue(version.documentType, value));
  return {
    ...toVersionSummary(version, { isCurrent: version.isCurrent }),
    documentId: version.documentId,
    status: version.run.status,
    parser: version.parser,
    text: version.parsedText,
    values,
    progress: summariseProgress(values.map((value) => value.review.state)),
  };
}

export function toDocumentDetail(document: DocumentDetailRecord): DocumentDetail {
  const { text: _text, ...currentVersion } = toVersionDetail(document.currentVersion);
  return {
    id: document.id,
    type: document.type,
    title: document.title,
    status: documentStatus(currentVersion.status),
    createdAt: iso(document.createdAt),
    updatedAt: iso(document.updatedAt),
    currentVersion,
    versions: document.versions.map((version) =>
      toVersionSummary(version, { isCurrent: version.id === document.currentVersion.id }),
    ),
  };
}

export function toDocumentSummary(document: DocumentListItemRecord): DocumentSummary {
  const run = document.currentVersion.run;
  if (run === null) {
    throw new Error(`Invariant violated: version ${document.currentVersion.id} has no run`);
  }
  return {
    id: document.id,
    type: document.type,
    title: document.title,
    status: documentStatus(run.status),
    currentVersion: {
      id: document.currentVersion.id,
      number: document.currentVersion.number,
      createdAt: iso(document.currentVersion.createdAt),
    },
    progress: document.progress,
    failure:
      run.failureCode === null ? null : { code: run.failureCode, message: run.failureMessage },
    createdAt: iso(document.createdAt),
    updatedAt: iso(document.updatedAt),
  };
}

export function toReviewedValue(record: ValueDetailRecord): ReviewedValue {
  return {
    ...toValue(record.documentType, record),
    documentId: record.documentId,
    versionNumber: record.versionNumber,
    isCurrent: record.isCurrent,
  };
}

export function toDocumentProgress(record: ProgressRecord): DocumentProgress {
  if (record.runStatus === null) {
    throw new Error(`Invariant violated: version ${String(record.versionNumber)} has no run`);
  }
  return {
    documentId: record.documentId,
    versionNumber: record.versionNumber,
    status: documentStatus(record.runStatus),
    ...record.progress,
  };
}
