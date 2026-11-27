import type { ModelCallRecord, ValidatedField } from '@lomi/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { addVersion, createDocument } from './documents.ts';
import {
  claimRun,
  commitExtraction,
  failRun,
  findRunsToReconcile,
  loadVersionFile,
  recordFencedAttempt,
  recordParsedText,
  releaseRun,
  renewLease,
  requeueRun,
  retryRun,
} from './runs.ts';
import { testDatabaseUrl, truncateAll } from './testing.ts';

const db = createPrismaClient(testDatabaseUrl('db'));
const lease = { workerId: 'worker-a', leaseMs: 30_000 };
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`);

const call: ModelCallRecord = {
  model: 'fake',
  prompt: { version: 'test' },
  rawResponse: { ok: true },
  stopReason: 'end_turn',
  requestId: null,
  inputTokens: 10,
  outputTokens: 5,
  usage: null,
  latencyMs: 3,
};

const values: ValidatedField[] = [
  {
    kind: 'found',
    fieldKey: 'invoice_number',
    fieldType: 'string',
    value: 'INV-1',
    raw: 'INV-1',
    quote: 'Invoice Number: INV-1',
    quoteStart: 0,
    quoteEnd: 21,
    quoteOccurrences: 1,
  },
  {
    kind: 'gap',
    fieldKey: 'due_date',
    fieldType: 'date',
    reason: 'quote_not_in_text',
    detail: 'The quoted passage does not appear in the document text.',
    rejectedQuote: 'Due: tomorrow',
    rejectedRaw: 'tomorrow',
  },
];

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function newRun() {
  return createDocument(db, {
    type: 'invoice',
    title: 'Invoice',
    file: { fileName: 'i.pdf', bytes: pdf('i') },
    trigger: 'upload',
  });
}

/** A new run whose version has parsed text, as it does by the time a worker commits. */
async function parsedRun() {
  const created = await newRun();
  await recordParsedText(db, created.versionId, {
    text: 'Invoice Number: INV-1',
    parser: 'test',
    pageCount: 1,
  });
  return created;
}

async function claimed(runId: string, workerId = 'worker-a') {
  const result = await claimRun(db, runId, { ...lease, workerId });
  if (result.kind !== 'claimed') throw new Error(`expected a claim, got ${result.kind}`);
  return result;
}

const expireLease = (runId: string) =>
  db.extractionRun.update({
    where: { id: runId },
    data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
  });

describe('claimRun', () => {
  it('claims a queued run: attempt 1, a lease, and an attempt row for this worker', async () => {
    const { runId, versionId } = await newRun();
    const claim = await claimed(runId);
    expect(claim).toMatchObject({
      attemptNumber: 1,
      versionId,
      documentType: 'invoice',
      parsedText: null,
    });

    const run = await db.extractionRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({
      status: 'extracting',
      attemptCount: 1,
      currentAttemptId: claim.attemptId,
    });
    expect(run.leaseExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).resolves.toMatchObject({
      number: 1,
      workerId: 'worker-a',
      outcome: null,
    });
  });

  it('refuses a run whose lease is held, so concurrent workers cannot both claim it', async () => {
    const { runId } = await newRun();
    const results = await Promise.all([
      claimRun(db, runId, { ...lease, workerId: 'worker-a' }),
      claimRun(db, runId, { ...lease, workerId: 'worker-b' }),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['busy', 'claimed']);
    expect(await db.extractionAttempt.count()).toBe(1);
  });

  it('re-claims after the lease expires and marks the abandoned attempt lease_lost', async () => {
    const { runId } = await newRun();
    const first = await claimed(runId, 'worker-a');
    await expireLease(runId);
    const second = await claimed(runId, 'worker-b');
    expect(second.attemptNumber).toBe(2);
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: first.attemptId } }),
    ).resolves.toMatchObject({
      outcome: 'lease_lost',
    });
  });

  it('fails the run with attempts_exhausted instead of claiming past the budget', async () => {
    const { runId } = await newRun();
    await db.extractionRun.update({ where: { id: runId }, data: { attemptCount: 3 } });
    await expect(claimRun(db, runId, lease)).resolves.toEqual({ kind: 'exhausted' });
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: runId } }),
    ).resolves.toMatchObject({
      status: 'failed',
      failureCode: 'attempts_exhausted',
    });
  });

  it('reports finished and missing runs without changing anything', async () => {
    const { runId } = await newRun();
    await db.extractionRun.update({
      where: { id: runId },
      data: { status: 'superseded', finishedAt: new Date() },
    });
    await expect(claimRun(db, runId, lease)).resolves.toEqual({
      kind: 'finished',
      status: 'superseded',
    });
    await expect(claimRun(db, '0193a000-0000-7000-8000-000000000000', lease)).resolves.toEqual({
      kind: 'missing',
    });
  });
});

describe('fencing (ADR 0005)', () => {
  it('renews the lease only for the attempt that holds it', async () => {
    const { runId } = await parsedRun();
    const first = await claimed(runId, 'worker-a');
    await expect(renewLease(db, runId, first.attemptId, 30_000)).resolves.toBe(true);
    await expireLease(runId);
    await claimed(runId, 'worker-b');
    await expect(renewLease(db, runId, first.attemptId, 30_000)).resolves.toBe(false);
  });

  it('commits values, the final status and the attempt log together', async () => {
    const { runId, versionId } = await parsedRun();
    const claim = await claimed(runId);
    await expect(
      commitExtraction(db, { runId, attemptId: claim.attemptId, versionId, values, call }),
    ).resolves.toEqual({
      kind: 'committed',
      baselineVersionNumber: null,
      carriedOver: 0,
      comparisons: { new: 2, unchanged: 0, changed: 0, not_comparable: 0 },
    });
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: runId } }),
    ).resolves.toMatchObject({
      status: 'extracted',
      currentAttemptId: null,
      leaseExpiresAt: null,
    });
    const stored = await db.extractedValue.findMany({
      where: { versionId },
      orderBy: { fieldKey: 'asc' },
    });
    expect(stored.map((value) => [value.fieldKey, value.gapReason, value.comparison])).toEqual([
      ['due_date', 'quote_not_in_text', 'new'],
      ['invoice_number', null, 'new'],
    ]);
    expect(stored[0]).toMatchObject({
      rejectedQuote: 'Due: tomorrow',
      rejectedRaw: 'tomorrow',
      value: null,
    });
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).resolves.toMatchObject({
      outcome: 'succeeded',
      model: 'fake',
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 3,
    });
  });

  it('rejects a commit from a stale attempt and writes no values', async () => {
    const { runId, versionId } = await parsedRun();
    const stale = await claimed(runId, 'worker-a');
    await expireLease(runId);
    const current = await claimed(runId, 'worker-b');

    await expect(
      commitExtraction(db, { runId, attemptId: stale.attemptId, versionId, values, call }),
    ).resolves.toEqual({ kind: 'fenced' });
    expect(await db.extractedValue.count()).toBe(0);
    await expect(
      commitExtraction(db, { runId, attemptId: current.attemptId, versionId, values, call }),
    ).resolves.toMatchObject({ kind: 'committed' });
  });

  it('rejects a commit after the run was superseded and records why', async () => {
    const { runId, versionId, documentId } = await parsedRun();
    const claim = await claimed(runId);
    await addVersion(db, documentId, { fileName: 'v2.pdf', bytes: pdf('v2') });

    await expect(
      commitExtraction(db, { runId, attemptId: claim.attemptId, versionId, values, call }),
    ).resolves.toEqual({ kind: 'fenced' });
    await expect(
      recordFencedAttempt(db, { runId, attemptId: claim.attemptId, call }),
    ).resolves.toBe('superseded');
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).resolves.toMatchObject({
      outcome: 'superseded',
      model: 'fake',
    });
    expect(await db.extractedValue.count()).toBe(0);
  });
});

describe('failure, retry and release', () => {
  it('fails a run with its reason, logging the attempt', async () => {
    const { runId } = await newRun();
    const claim = await claimed(runId);
    await expect(
      failRun(db, {
        runId,
        attemptId: claim.attemptId,
        code: 'llm_refusal',
        message: 'declined',
        call,
      }),
    ).resolves.toBe(true);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: runId } }),
    ).resolves.toMatchObject({
      status: 'failed',
      failureCode: 'llm_refusal',
      failureMessage: 'declined',
    });
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).resolves.toMatchObject({
      outcome: 'failed',
      errorCode: 'llm_refusal',
    });
  });

  it('requeues after a retryable error with a retry time, keeping the attempt count', async () => {
    const { runId } = await newRun();
    const claim = await claimed(runId);
    const retryAt = new Date(Date.now() + 5_000);
    await expect(
      requeueRun(db, {
        runId,
        attemptId: claim.attemptId,
        code: 'llm_overloaded',
        message: '529',
        retryAt,
        call: null,
      }),
    ).resolves.toBe(true);
    const run = await db.extractionRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({
      status: 'queued',
      attemptCount: 1,
      lastErrorCode: 'llm_overloaded',
      currentAttemptId: null,
    });
    expect(run.retryAt?.getTime()).toBe(retryAt.getTime());
  });

  it('releases a run on shutdown without spending an attempt', async () => {
    const { runId } = await newRun();
    const claim = await claimed(runId);
    await expect(releaseRun(db, { runId, attemptId: claim.attemptId })).resolves.toBe(true);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: runId } }),
    ).resolves.toMatchObject({
      status: 'queued',
      attemptCount: 0,
      currentAttemptId: null,
    });
    await expect(
      db.extractionAttempt.findUniqueOrThrow({ where: { id: claim.attemptId } }),
    ).resolves.toMatchObject({
      outcome: 'released',
    });
    const next = await claimed(runId);
    expect(next.attemptNumber).toBe(2);
  });

  it('ignores failure, requeue and release from a stale attempt', async () => {
    const { runId } = await newRun();
    const stale = await claimed(runId, 'worker-a');
    await expireLease(runId);
    await claimed(runId, 'worker-b');
    await expect(
      failRun(db, {
        runId,
        attemptId: stale.attemptId,
        code: 'llm_auth',
        message: 'x',
        call: null,
      }),
    ).resolves.toBe(false);
    await expect(
      requeueRun(db, {
        runId,
        attemptId: stale.attemptId,
        code: 'llm_timeout',
        message: 'x',
        retryAt: new Date(),
        call: null,
      }),
    ).resolves.toBe(false);
    await expect(releaseRun(db, { runId, attemptId: stale.attemptId })).resolves.toBe(false);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: runId } }),
    ).resolves.toMatchObject({ status: 'extracting' });
  });
});

describe('parsed text and files', () => {
  it('writes parsed text once; a second writer gets the stored text back', async () => {
    const { versionId } = await newRun();
    await expect(
      recordParsedText(db, versionId, { text: 'first', parser: 'unpdf@2.2.3', pageCount: 1 }),
    ).resolves.toBe('first');
    await expect(
      recordParsedText(db, versionId, { text: 'second', parser: 'unpdf@2.2.3', pageCount: 1 }),
    ).resolves.toBe('first');
  });

  it('loads the original PDF bytes', async () => {
    const { versionId } = await newRun();
    await expect(loadVersionFile(db, versionId)).resolves.toEqual(pdf('i'));
  });
});

describe('findRunsToReconcile', () => {
  it('returns queued runs and runs whose lease expired, with their retry time', async () => {
    const queued = await newRun();
    const held = await newRun();
    const expired = await newRun();
    const done = await newRun();
    await claimed(held.runId);
    await claimed(expired.runId);
    await expireLease(expired.runId);
    await db.extractionRun.update({
      where: { id: done.runId },
      data: { status: 'extracted', finishedAt: new Date() },
    });

    const runs = await findRunsToReconcile(db, 100);
    expect(runs.map((run) => run.id).sort()).toEqual([queued.runId, expired.runId].sort());
    expect(runs.every((run) => run.retryAt === null)).toBe(true);
  });
});

describe('retryRun', () => {
  it('creates a new queued run for a failed current version', async () => {
    const { runId, documentId, versionId } = await newRun();
    const claim = await claimed(runId);
    await failRun(db, {
      runId,
      attemptId: claim.attemptId,
      code: 'no_text',
      message: 'no text layer',
      call: null,
    });

    const result = await retryRun(db, documentId);
    expect(result).toMatchObject({ kind: 'retried' });
    if (result.kind !== 'retried') throw new Error('unreachable');
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: result.runId } }),
    ).resolves.toMatchObject({
      versionId,
      status: 'queued',
      trigger: 'retry',
      retryOfRunId: runId,
    });
  });

  it('refuses when the latest run is not failed', async () => {
    const { documentId } = await newRun();
    await expect(retryRun(db, documentId)).resolves.toEqual({
      kind: 'not_retryable',
      status: 'queued',
    });
    await expect(retryRun(db, '0193a000-0000-7000-8000-000000000000')).resolves.toEqual({
      kind: 'missing',
    });
  });

  it('creates exactly one run when two retries race', async () => {
    const { runId, documentId } = await newRun();
    const claim = await claimed(runId);
    await failRun(db, {
      runId,
      attemptId: claim.attemptId,
      code: 'llm_auth',
      message: 'x',
      call: null,
    });

    const results = await Promise.all([retryRun(db, documentId), retryRun(db, documentId)]);
    expect(results.map((result) => result.kind).sort()).toEqual(['not_retryable', 'retried']);
    expect(await db.extractionRun.count()).toBe(2);
  });

  it('never queues a retry on a version that a concurrent upload just replaced', async () => {
    const { runId, documentId, versionId } = await newRun();
    const claim = await claimed(runId);
    await failRun(db, {
      runId,
      attemptId: claim.attemptId,
      code: 'llm_auth',
      message: 'x',
      call: null,
    });

    // An upload of version 2 in flight: it has bumped the document's version counter (as
    // addVersion does) and created version 2 with a queued run, but not committed yet.
    let commitUpload: () => void = () => undefined;
    const uploadMayCommit = new Promise<void>((resolve) => {
      commitUpload = resolve;
    });
    let uploadStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      uploadStarted = resolve;
    });
    const upload = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`UPDATE "document" SET "latest_version_number" = 2 WHERE "id" = ${documentId}::uuid`;
        const version = await tx.documentVersion.create({
          data: {
            documentId,
            number: 2,
            fileName: 'v2.pdf',
            sizeBytes: 3,
            sha256: 'x'.repeat(64),
            file: { create: { bytes: pdf('v2') } },
          },
        });
        await tx.extractionRun.create({ data: { versionId: version.id, trigger: 'upload' } });
        uploadStarted();
        await uploadMayCommit;
      },
      { timeout: 10_000 },
    );
    await started;

    // Let the retry run against the in-flight upload: it either finishes (the race) or waits for
    // the upload's lock on the document row (the fix). Only then may the upload commit.
    const retryState = { settled: false };
    const retry = retryRun(db, documentId).finally(() => {
      retryState.settled = true;
    });
    const observer = createPrismaClient(testDatabaseUrl('db'));
    try {
      for (;;) {
        if (retryState.settled) break;
        const [waiting] = await observer.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if ((waiting?.count ?? 0n) > 0n) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      await observer.$disconnect();
    }
    commitUpload();
    await upload;

    await expect(retry).resolves.toEqual({ kind: 'not_retryable', status: 'queued' });
    expect(
      await db.extractionRun.count({
        where: { versionId, status: { in: ['queued', 'extracting'] } },
      }),
    ).toBe(0);
  });
});
