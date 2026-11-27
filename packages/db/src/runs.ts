import type { DocumentType, FailureCode, ModelCallRecord, ValidatedField } from '@lomi/core';

import type { PrismaClient } from './client.ts';
import { Prisma, type RunStatus } from './generated/prisma/client.ts';

/**
 * Run lifecycle writes for the worker (DESIGN section 4, ADR 0005). A claim takes the run's row
 * lock, starts a new attempt and stores its id as the fencing token; every later write matches
 * that token and `status = 'extracting'`, so a worker that lost its lease cannot change anything.
 * Lease times use the database clock.
 */

export type ClaimResult =
  | {
      readonly kind: 'claimed';
      readonly attemptId: string;
      /** 1-based number of this attempt among all attempts of the run (releases included). */
      readonly attemptNumber: number;
      /** Attempts counted against the budget, including this one. */
      readonly attemptsMade: number;
      readonly maxAttempts: number;
      readonly versionId: string;
      readonly documentType: DocumentType;
      readonly parsedText: string | null;
    }
  | { readonly kind: 'missing' }
  | { readonly kind: 'finished'; readonly status: RunStatus }
  | { readonly kind: 'busy' }
  | { readonly kind: 'exhausted' };

interface LockedRun {
  status: RunStatus;
  attempt_count: number;
  max_attempts: number;
  current_attempt_id: string | null;
  lease_expired: boolean | null;
  version_id: string;
}

const TERMINAL: readonly RunStatus[] = ['extracted', 'failed', 'superseded'];

export async function claimRun(
  db: PrismaClient,
  runId: string,
  { workerId, leaseMs }: { workerId: string; leaseMs: number },
): Promise<ClaimResult> {
  return db.$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<LockedRun[]>`
      SELECT "status", "attempt_count", "max_attempts", "current_attempt_id",
             ("lease_expires_at" < now()) AS "lease_expired", "version_id"
      FROM "extraction_run" WHERE "id" = ${runId}::uuid
      FOR UPDATE`;
    if (run === undefined) return { kind: 'missing' };
    if (TERMINAL.includes(run.status)) return { kind: 'finished', status: run.status };
    if (run.status === 'extracting' && run.lease_expired !== true) return { kind: 'busy' };

    // Queued, or extracting with an expired lease: the previous holder is gone.
    if (run.status === 'extracting' && run.current_attempt_id !== null) {
      await tx.extractionAttempt.updateMany({
        where: { id: run.current_attempt_id, outcome: null },
        data: { outcome: 'lease_lost', finishedAt: new Date() },
      });
    }
    if (run.attempt_count >= run.max_attempts) {
      await tx.extractionRun.update({
        where: { id: runId },
        data: {
          status: 'failed',
          failureCode: 'attempts_exhausted' satisfies FailureCode,
          failureMessage: `All ${String(run.max_attempts)} attempts were used.`,
          finishedAt: new Date(),
          currentAttemptId: null,
          leaseExpiresAt: null,
          retryAt: null,
        },
      });
      return { kind: 'exhausted' };
    }

    const attemptNumber = (await tx.extractionAttempt.count({ where: { runId } })) + 1;
    const attempt = await tx.extractionAttempt.create({
      data: { runId, number: attemptNumber, workerId },
      select: { id: true },
    });
    await tx.$executeRaw`
      UPDATE "extraction_run"
      SET "status" = 'extracting',
          "attempt_count" = "attempt_count" + 1,
          "current_attempt_id" = ${attempt.id}::uuid,
          "lease_expires_at" = now() + (${leaseMs}::int * interval '1 millisecond'),
          "started_at" = coalesce("started_at", now()),
          "retry_at" = NULL,
          "updated_at" = now()
      WHERE "id" = ${runId}::uuid`;

    const version = await tx.documentVersion.findUniqueOrThrow({
      where: { id: run.version_id },
      select: { parsedText: true, document: { select: { type: true } } },
    });
    return {
      kind: 'claimed',
      attemptId: attempt.id,
      attemptNumber,
      attemptsMade: run.attempt_count + 1,
      maxAttempts: run.max_attempts,
      versionId: run.version_id,
      documentType: version.document.type,
      parsedText: version.parsedText,
    };
  });
}

/** Extends the lease. False means the attempt no longer holds the run: stop working on it. */
export async function renewLease(
  db: PrismaClient,
  runId: string,
  attemptId: string,
  leaseMs: number,
): Promise<boolean> {
  const updated = await db.$executeRaw`
    UPDATE "extraction_run"
    SET "lease_expires_at" = now() + (${leaseMs}::int * interval '1 millisecond'), "updated_at" = now()
    WHERE "id" = ${runId}::uuid AND "status" = 'extracting' AND "current_attempt_id" = ${attemptId}::uuid`;
  return updated === 1;
}

/** Moves a run out of `extracting` only if `attemptId` still holds it. */
async function fencedUpdate(
  tx: Prisma.TransactionClient,
  runId: string,
  attemptId: string,
  data: Prisma.ExtractionRunUpdateManyMutationInput,
): Promise<boolean> {
  const { count } = await tx.extractionRun.updateMany({
    where: { id: runId, status: 'extracting', currentAttemptId: attemptId },
    data: { ...data, currentAttemptId: null, leaseExpiresAt: null },
  });
  return count === 1;
}

function callData(call: ModelCallRecord | null): Prisma.ExtractionAttemptUpdateInput {
  if (call === null) return {};
  return {
    model: call.model,
    prompt: toJson(call.prompt),
    rawResponse: toJson(call.rawResponse),
    stopReason: call.stopReason,
    requestId: call.requestId,
    inputTokens: call.inputTokens,
    outputTokens: call.outputTokens,
    usage: toJson(call.usage),
    latencyMs: call.latencyMs,
  };
}

function toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null || value === undefined
    ? Prisma.JsonNull
    : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);
}

function valueRow(runId: string, versionId: string, field: ValidatedField) {
  const common = { runId, versionId, fieldKey: field.fieldKey, fieldType: field.fieldType };
  if (field.kind === 'found') {
    return {
      ...common,
      value: toJson(field.value),
      raw: field.raw,
      quote: field.quote,
      quoteStart: field.quoteStart,
      quoteEnd: field.quoteEnd,
      quoteOccurrences: field.quoteOccurrences,
      comparison: 'new' as const,
    };
  }
  return {
    ...common,
    value: Prisma.DbNull,
    gapReason: field.reason,
    gapDetail: field.detail,
    rejectedQuote: field.rejectedQuote,
    rejectedRaw: field.rejectedRaw,
    comparison: 'new' as const,
  };
}

/**
 * Commits an extraction: the fenced status change, every value and the attempt log in one
 * transaction (ADR 0005). Values are stored with comparison `new`; carry-over arrives in Step 3.
 */
export async function commitExtraction(
  db: PrismaClient,
  input: {
    runId: string;
    attemptId: string;
    versionId: string;
    values: readonly ValidatedField[];
    call: ModelCallRecord;
  },
): Promise<'committed' | 'fenced'> {
  return db.$transaction(async (tx) => {
    const held = await fencedUpdate(tx, input.runId, input.attemptId, {
      status: 'extracted',
      finishedAt: new Date(),
    });
    if (!held) return 'fenced';
    await tx.extractedValue.createMany({
      data: input.values.map((field) => valueRow(input.runId, input.versionId, field)),
    });
    await tx.extractionAttempt.update({
      where: { id: input.attemptId },
      data: { outcome: 'succeeded', finishedAt: new Date(), ...callData(input.call) },
    });
    return 'committed';
  });
}

/** Records why a fenced-out attempt's result was discarded: superseded, or its lease was lost. */
export async function recordFencedAttempt(
  db: PrismaClient,
  input: { runId: string; attemptId: string; call: ModelCallRecord | null },
): Promise<'superseded' | 'lease_lost'> {
  const run = await db.extractionRun.findUniqueOrThrow({
    where: { id: input.runId },
    select: { status: true },
  });
  const outcome = run.status === 'superseded' ? 'superseded' : 'lease_lost';
  await db.extractionAttempt.updateMany({
    where: { id: input.attemptId, outcome: null },
    data: {
      outcome,
      finishedAt: new Date(),
      ...(callData(input.call) as Prisma.ExtractionAttemptUpdateManyMutationInput),
    },
  });
  return outcome;
}

interface AttemptFailure {
  runId: string;
  attemptId: string;
  code: FailureCode;
  message: string;
  call: ModelCallRecord | null;
}

/** Fails the run permanently with a visible reason. False if the attempt no longer holds it. */
export async function failRun(db: PrismaClient, input: AttemptFailure): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const held = await fencedUpdate(tx, input.runId, input.attemptId, {
      status: 'failed',
      failureCode: input.code,
      failureMessage: input.message,
      finishedAt: new Date(),
      retryAt: null,
    });
    if (held) {
      await tx.extractionAttempt.update({
        where: { id: input.attemptId },
        data: {
          outcome: 'failed',
          errorCode: input.code,
          errorMessage: input.message,
          finishedAt: new Date(),
          ...callData(input.call),
        },
      });
    }
    return held;
  });
}

/** Returns the run to `queued` after a retryable error, to be retried at `retryAt`. */
export async function requeueRun(
  db: PrismaClient,
  input: AttemptFailure & { retryAt: Date },
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const held = await fencedUpdate(tx, input.runId, input.attemptId, {
      status: 'queued',
      lastErrorCode: input.code,
      lastErrorMessage: input.message,
      retryAt: input.retryAt,
    });
    if (held) {
      await tx.extractionAttempt.update({
        where: { id: input.attemptId },
        data: {
          outcome: 'retryable_error',
          errorCode: input.code,
          errorMessage: input.message,
          finishedAt: new Date(),
          ...callData(input.call),
        },
      });
    }
    return held;
  });
}

/**
 * Graceful shutdown: hands the run back to `queued` without spending an attempt, so restarts can
 * never exhaust the budget. The attempt is logged as `released`.
 */
export async function releaseRun(
  db: PrismaClient,
  input: { runId: string; attemptId: string },
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const held = await fencedUpdate(tx, input.runId, input.attemptId, {
      status: 'queued',
      attemptCount: { decrement: 1 },
    });
    if (held) {
      await tx.extractionAttempt.update({
        where: { id: input.attemptId },
        data: { outcome: 'released', finishedAt: new Date() },
      });
    }
    return held;
  });
}

/** Writes a version's parsed text once (ADR 0010) and returns whatever text is stored. */
export async function recordParsedText(
  db: PrismaClient,
  versionId: string,
  parsed: { text: string; parser: string; pageCount: number },
): Promise<string> {
  await db.documentVersion.updateMany({
    where: { id: versionId, parsedText: null },
    data: {
      parsedText: parsed.text,
      parser: parsed.parser,
      pageCount: parsed.pageCount,
      parsedAt: new Date(),
    },
  });
  const version = await db.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
    select: { parsedText: true },
  });
  if (version.parsedText === null) throw new Error(`Version ${versionId} has no parsed text`);
  return version.parsedText;
}

export async function loadVersionFile(db: PrismaClient, versionId: string): Promise<Uint8Array> {
  const file = await db.versionFile.findUniqueOrThrow({
    where: { versionId },
    select: { bytes: true },
  });
  return new Uint8Array(file.bytes);
}

/**
 * Runs the reconciler must make sure are in the queue (ADR 0004): queued runs, and extracting
 * runs whose lease expired (their worker is gone). Oldest first.
 */
export async function findRunsToReconcile(
  db: PrismaClient,
  limit: number,
): Promise<{ id: string; retryAt: Date | null }[]> {
  return db.$queryRaw<{ id: string; retryAt: Date | null }[]>`
    SELECT "id", "retry_at" AS "retryAt"
    FROM "extraction_run"
    WHERE "status" = 'queued' OR ("status" = 'extracting' AND "lease_expires_at" < now())
    ORDER BY "queued_at"
    LIMIT ${limit}::int`;
}

export type RetryResult =
  | { readonly kind: 'retried'; readonly runId: string }
  | { readonly kind: 'not_retryable'; readonly status: RunStatus }
  | { readonly kind: 'missing' };

/**
 * A user retry: a new queued run for the document's newest version when its latest run failed.
 * The failed run stays as history. Two concurrent retries create one run (row lock, plus the
 * one-active-run-per-version index).
 */
export async function retryRun(db: PrismaClient, documentId: string): Promise<RetryResult> {
  try {
    return await db.$transaction(async (tx) => {
      const [latest] = await tx.$queryRaw<{ id: string; status: RunStatus; version_id: string }[]>`
        SELECT r."id", r."status", r."version_id"
        FROM "extraction_run" r
        JOIN "document_version" v ON v."id" = r."version_id"
        WHERE v."document_id" = ${documentId}::uuid
          AND v."number" = (SELECT max("number") FROM "document_version" WHERE "document_id" = ${documentId}::uuid)
        ORDER BY r."created_at" DESC, r."id" DESC
        LIMIT 1
        FOR UPDATE OF r`;
      if (latest === undefined) return { kind: 'missing' } as const;
      if (latest.status !== 'failed')
        return { kind: 'not_retryable', status: latest.status } as const;
      const run = await tx.extractionRun.create({
        data: { versionId: latest.version_id, trigger: 'retry', retryOfRunId: latest.id },
        select: { id: true },
      });
      return { kind: 'retried', runId: run.id } as const;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { kind: 'not_retryable', status: 'queued' };
    }
    throw error;
  }
}
