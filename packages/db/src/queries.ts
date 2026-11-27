import {
  fieldsFor,
  reviewState,
  summariseProgress,
  type DocumentType,
  type Progress,
} from '@lomi/core';

import type { PrismaClient } from './client.ts';
import type { Prisma, RunStatus } from './generated/prisma/client.ts';

/**
 * Read models for the API. Plain objects shaped for the HTTP contracts; the API maps them to DTOs.
 * "Current version" means the highest version number (the newest upload, ADR 0009).
 */

type Reader = Prisma.TransactionClient;

/**
 * Each read model runs in one REPEATABLE READ transaction so its several queries see a single
 * snapshot. Without it, an upload committing between two queries made the "current" version's
 * run look superseded (found by the concurrent-upload integration test).
 */
function snapshot<T>(db: PrismaClient, read: (tx: Reader) => Promise<T>): Promise<T> {
  return db.$transaction(read, { isolationLevel: 'RepeatableRead' });
}

const runSelect = {
  id: true,
  status: true,
  trigger: true,
  attemptCount: true,
  maxAttempts: true,
  failureCode: true,
  failureMessage: true,
  lastErrorCode: true,
  lastErrorMessage: true,
  retryAt: true,
  queuedAt: true,
  startedAt: true,
  finishedAt: true,
  attempts: {
    orderBy: { number: 'asc' },
    select: {
      number: true,
      outcome: true,
      model: true,
      stopReason: true,
      inputTokens: true,
      outputTokens: true,
      latencyMs: true,
      errorCode: true,
      errorMessage: true,
      startedAt: true,
      finishedAt: true,
    },
  },
} as const satisfies Prisma.ExtractionRunSelect;

const latestRun = {
  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  take: 1,
  select: runSelect,
} as const satisfies Prisma.DocumentVersion$runsArgs;

const reviewSelect = {
  id: true,
  sequence: true,
  action: true,
  correctedValue: true,
  note: true,
  origin: true,
  carriedFromReviewId: true,
  createdAt: true,
} as const satisfies Prisma.ReviewSelect;

const latestReview = {
  orderBy: { sequence: 'desc' },
  take: 1,
  select: reviewSelect,
} as const satisfies Prisma.ExtractedValue$reviewsArgs;

const valueSelect = {
  id: true,
  fieldKey: true,
  fieldType: true,
  value: true,
  raw: true,
  quote: true,
  quoteStart: true,
  quoteEnd: true,
  quoteOccurrences: true,
  gapReason: true,
  gapDetail: true,
  rejectedQuote: true,
  rejectedRaw: true,
  comparison: true,
  createdAt: true,
  reviews: latestReview,
  previousValue: {
    select: {
      id: true,
      value: true,
      raw: true,
      quote: true,
      gapReason: true,
      version: { select: { number: true } },
      reviews: latestReview,
    },
  },
} as const satisfies Prisma.ExtractedValueSelect;

export type RunRecord = Prisma.ExtractionRunGetPayload<{ select: typeof runSelect }>;
export type ReviewRecord = Prisma.ReviewGetPayload<{ select: typeof reviewSelect }>;
type ValueRow = Prisma.ExtractedValueGetPayload<{ select: typeof valueSelect }>;

export interface PreviousValueRecord {
  readonly id: string;
  readonly versionNumber: number;
  readonly value: Prisma.JsonValue;
  readonly raw: string | null;
  readonly quote: string | null;
  readonly gapReason: ValueRow['gapReason'];
  readonly latestReview: ReviewRecord | null;
}

export type ValueRecord = Omit<ValueRow, 'reviews' | 'previousValue'> & {
  readonly latestReview: ReviewRecord | null;
  readonly previousValue: PreviousValueRecord | null;
};

export interface VersionSummaryRecord {
  readonly id: string;
  readonly number: number;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly createdAt: Date;
  readonly run: RunRecord | null;
}

export interface VersionDetailRecord extends VersionSummaryRecord {
  readonly documentId: string;
  /** Whether this is the document's newest version. */
  readonly isCurrent: boolean;
  readonly documentType: DocumentType;
  readonly sha256: string;
  readonly parsedText: string | null;
  readonly parser: string | null;
  readonly values: readonly ValueRecord[];
}

/** One value with the version it belongs to (the review endpoint's response). */
export interface ValueDetailRecord extends ValueRecord {
  readonly documentId: string;
  readonly documentType: DocumentType;
  readonly versionNumber: number;
  readonly isCurrent: boolean;
}

/** Review progress of a document's current version (DESIGN section 6). */
export interface ProgressRecord {
  readonly documentId: string;
  readonly versionNumber: number;
  /** Status of the current version's latest run. */
  readonly runStatus: RunStatus | null;
  /** Counts over the version's values; all zero until it is extracted. */
  readonly progress: Progress;
}

export interface DocumentHeaderRecord {
  readonly id: string;
  readonly externalRef: string | null;
  readonly type: DocumentType;
  readonly title: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DocumentListItemRecord extends DocumentHeaderRecord {
  readonly currentVersion: Pick<VersionSummaryRecord, 'id' | 'number' | 'createdAt' | 'run'>;
  readonly progress: Progress;
}

export interface DocumentDetailRecord extends DocumentHeaderRecord {
  readonly versions: readonly VersionSummaryRecord[];
  readonly currentVersion: VersionDetailRecord;
}

const headerSelect = {
  id: true,
  externalRef: true,
  type: true,
  title: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DocumentSelect;

/** Documents newest first, each with its current version, latest run and review progress. */
export function listDocuments(db: PrismaClient): Promise<DocumentListItemRecord[]> {
  return snapshot(db, readDocumentList);
}

/** A document with its version history (newest first) and its current version in full. */
export function getDocument(
  db: PrismaClient,
  documentId: string,
): Promise<DocumentDetailRecord | null> {
  return snapshot(db, (tx) => readDocument(tx, documentId));
}

/** One version of a document by number, with parsed text and values in catalogue order. */
export function getVersion(
  db: PrismaClient,
  documentId: string,
  number: number,
): Promise<VersionDetailRecord | null> {
  return snapshot(db, (tx) => readVersion(tx, documentId, number));
}

/** One value by id, with its latest review and previous value, or null. */
export function getValue(db: PrismaClient, valueId: string): Promise<ValueDetailRecord | null> {
  return snapshot(db, async (tx) => {
    const row = await tx.extractedValue.findUnique({
      where: { id: valueId },
      select: {
        ...valueSelect,
        version: {
          select: {
            number: true,
            documentId: true,
            document: { select: { type: true, latestVersionNumber: true } },
          },
        },
      },
    });
    if (row === null) return null;
    const { version, ...value } = row;
    return {
      ...toValueRecord(value),
      documentId: version.documentId,
      documentType: version.document.type,
      versionNumber: version.number,
      isCurrent: version.number === version.document.latestVersionNumber,
    };
  });
}

/** Pending, approved, corrected and carried-over counts for the current version, or null. */
export function getProgress(db: PrismaClient, documentId: string): Promise<ProgressRecord | null> {
  return snapshot(db, async (tx) => {
    const document = await tx.document.findUnique({
      where: { id: documentId },
      select: {
        versions: {
          orderBy: { number: 'desc' },
          take: 1,
          select: {
            number: true,
            runs: { ...latestRun, select: { status: true } },
            values: {
              select: { reviews: { ...latestReview, select: { action: true, origin: true } } },
            },
          },
        },
      },
    });
    const version = document?.versions[0];
    if (version === undefined) return null;
    return {
      documentId,
      versionNumber: version.number,
      runStatus: version.runs[0]?.status ?? null,
      progress: summariseProgress(
        version.values.map((value) => reviewState(value.reviews[0] ?? null)),
      ),
    };
  });
}

async function readDocumentList(db: Reader): Promise<DocumentListItemRecord[]> {
  const documents = await db.document.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      ...headerSelect,
      versions: {
        orderBy: { number: 'desc' },
        take: 1,
        select: { id: true, number: true, createdAt: true, runs: latestRun },
      },
    },
  });
  const currentVersionIds = documents.flatMap((document) =>
    document.versions.map((version) => version.id),
  );
  const values = await db.extractedValue.findMany({
    where: { versionId: { in: currentVersionIds } },
    select: {
      versionId: true,
      reviews: { ...latestReview, select: { action: true, origin: true } },
    },
  });

  return documents.flatMap((document) => {
    const [version] = document.versions;
    if (version === undefined) return [];
    const states = values
      .filter((value) => value.versionId === version.id)
      .map((value) => reviewState(value.reviews[0] ?? null));
    return [
      {
        ...header(document),
        currentVersion: {
          id: version.id,
          number: version.number,
          createdAt: version.createdAt,
          run: version.runs[0] ?? null,
        },
        progress: summariseProgress(states),
      },
    ];
  });
}

async function readDocument(db: Reader, documentId: string): Promise<DocumentDetailRecord | null> {
  const document = await db.document.findUnique({
    where: { id: documentId },
    select: {
      ...headerSelect,
      versions: {
        orderBy: { number: 'desc' },
        select: {
          id: true,
          number: true,
          fileName: true,
          sizeBytes: true,
          createdAt: true,
          runs: latestRun,
        },
      },
    },
  });
  const current = document?.versions[0];
  if (document === null || current === undefined) return null;
  const currentVersion = await readVersion(db, documentId, current.number);
  if (currentVersion === null) return null;
  return {
    ...header(document),
    versions: document.versions.map(({ runs, ...version }) => ({
      ...version,
      run: runs[0] ?? null,
    })),
    currentVersion,
  };
}

async function readVersion(
  db: Reader,
  documentId: string,
  number: number,
): Promise<VersionDetailRecord | null> {
  const version = await db.documentVersion.findUnique({
    where: { documentId_number: { documentId, number } },
    select: {
      id: true,
      documentId: true,
      number: true,
      fileName: true,
      sizeBytes: true,
      sha256: true,
      createdAt: true,
      parsedText: true,
      parser: true,
      document: { select: { type: true, latestVersionNumber: true } },
      runs: latestRun,
      values: { select: valueSelect },
    },
  });
  if (version === null) return null;

  const order = new Map(fieldsFor(version.document.type).map((field, index) => [field.key, index]));
  const position = (key: string) => order.get(key) ?? Number.MAX_SAFE_INTEGER;
  const values = [...version.values]
    .sort((a, b) => position(a.fieldKey) - position(b.fieldKey))
    .map(toValueRecord);

  const { document, runs, ...rest } = version;
  return {
    ...rest,
    documentType: document.type,
    isCurrent: rest.number === document.latestVersionNumber,
    run: runs[0] ?? null,
    values,
  };
}

function header(document: Prisma.DocumentGetPayload<{ select: typeof headerSelect }>) {
  return {
    id: document.id,
    externalRef: document.externalRef,
    type: document.type,
    title: document.title,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function toValueRecord({ reviews, previousValue, ...value }: ValueRow): ValueRecord {
  return {
    ...value,
    latestReview: reviews[0] ?? null,
    previousValue:
      previousValue === null
        ? null
        : {
            id: previousValue.id,
            versionNumber: previousValue.version.number,
            value: previousValue.value,
            raw: previousValue.raw,
            quote: previousValue.quote,
            gapReason: previousValue.gapReason,
            latestReview: previousValue.reviews[0] ?? null,
          },
  };
}
