import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import {
  EXTRACTION_JOB_NAME,
  EXTRACTION_QUEUE,
  extractionJobOptions,
  type ExtractionJob,
} from '@lomi/contracts';
import type { ExtractionModel } from '@lomi/core';
import { addVersion, claimRun, createDocument, createPrismaClient, retryRun } from '@lomi/db';
import { testDatabaseUrl, truncateAll } from '@lomi/db/testing';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { GOLDEN } from '../eval/golden.ts';
import { createFakeModel, type FakeStep } from '../llm/fake-model.ts';
import { parsePdf } from '../pdf/parse-pdf.ts';
import { createExtractionWorker } from '../queue/extraction-worker.ts';
import { createReconciler } from '../queue/reconciler.ts';
import { buildPdf } from '../testing/pdf.ts';
import { processRun, type RunProcessorDeps } from './process-run.ts';

/**
 * Failure modes from DESIGN section 9, driven deterministically: the processor is called directly,
 * and a gate holds the fake model's call open while the test expires a lease, supersedes the run,
 * flushes Redis or shuts down. No sleeps.
 */

const db = createPrismaClient(testDatabaseUrl('worker'));
// A Redis database of its own, so FLUSHDB here cannot disturb other packages' tests.
const redisUrl = (() => {
  const url = new URL(process.env.TEST_REDIS_URL ?? 'redis://localhost:56379');
  url.pathname = '/1';
  return url.toString();
})();
const prefix = `test-${randomUUID()}`;
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
const queue = new Queue<ExtractionJob, unknown, typeof EXTRACTION_JOB_NAME>(EXTRACTION_QUEUE, {
  connection: redis,
  prefix,
  defaultJobOptions: extractionJobOptions,
});
const silent = pino({ level: 'silent' });
const reconciler = createReconciler({ db, queue, intervalMs: 60_000, logger: silent });
const flushRedis = () => redis.flushdb();

const repo = new URL('../../../../', import.meta.url);
const fixture = (file: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/documents/${file}`, repo)));

function deps(
  model: ExtractionModel | null,
  overrides: Partial<RunProcessorDeps> = {},
): RunProcessorDeps {
  return {
    db,
    model,
    parsePdf,
    workerId: 'worker-a',
    leaseMs: 30_000,
    heartbeatMs: 60_000,
    backoff: { baseMs: 1_000, maxMs: 60_000 },
    dailyCallLimit: null,
    logger: silent,
    ...overrides,
  };
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A fake whose first call signals `started` and then waits for `release`. */
function gatedModel(rest: FakeStep[] = []) {
  const started = deferred();
  const release = deferred();
  const model = createFakeModel({
    script: [{ kind: 'respond', onCall: started.resolve, waitFor: release.promise }, ...rest],
  });
  return { model, started: started.promise, release: release.resolve };
}

async function uploadInvoice(bytes = fixture('invoice-001.pdf')) {
  return createDocument(db, {
    type: 'invoice',
    title: 'Invoice',
    file: { fileName: 'invoice.pdf', bytes },
    trigger: 'upload',
  });
}

const run = (runId: string) => db.extractionRun.findUniqueOrThrow({ where: { id: runId } });
const valuesOf = (versionId: string) =>
  db.extractedValue.findMany({ where: { versionId }, orderBy: { fieldKey: 'asc' } });
const attemptsOf = (runId: string) =>
  db.extractionAttempt.findMany({ where: { runId }, orderBy: { number: 'asc' } });
const expireLease = (runId: string) =>
  db.extractionRun.update({
    where: { id: runId },
    data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
  });

beforeEach(async () => {
  await truncateAll(db);
  await flushRedis();
});

afterAll(async () => {
  await reconciler.stop();
  await queue.close();
  redis.disconnect();
  await db.$disconnect();
});

describe('happy path', () => {
  it('parses once, extracts, validates evidence and commits values matching the golden file', async () => {
    const { runId, versionId } = await uploadInvoice();
    await expect(processRun(runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'extracted',
    });

    const version = await db.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.parsedText).toBe(
      readFileSync(new URL('packages/core/test-fixtures/invoice-001.v1.txt', repo), 'utf8'),
    );
    expect(version.parser).toBe('unpdf@2.2.3');

    const golden = GOLDEN.find((entry) => entry.id === 'invoice-001.v1');
    const values = await valuesOf(versionId);
    expect(values).toHaveLength(5);
    for (const value of values) {
      const expected = golden?.fields[value.fieldKey];
      expect(value.gapReason, value.fieldKey).toBeNull();
      expect(value.value, value.fieldKey).toEqual(
        expected?.status === 'found' ? expected.value : undefined,
      );
      expect(value.comparison).toBe('new');
    }
    await expect(run(runId)).resolves.toMatchObject({ status: 'extracted', attemptCount: 1 });
    const [attempt] = await attemptsOf(runId);
    expect(attempt).toMatchObject({ outcome: 'succeeded', model: 'fake', stopReason: 'end_turn' });
    expect(attempt?.prompt).toMatchObject({ version: 'extraction-v1' });
  });
});

describe('duplicates and crashes', () => {
  it('ignores redelivery after commit (a crash after commit, before the queue acknowledged)', async () => {
    const { runId, versionId } = await uploadInvoice();
    await processRun(runId, deps(createFakeModel()));
    await expect(processRun(runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'skipped',
      reason: 'finished',
    });
    expect(await valuesOf(versionId)).toHaveLength(5);
    expect(await attemptsOf(runId)).toHaveLength(1);
  });

  it('produces one value set when the same job is delivered twice at once', async () => {
    const { runId, versionId } = await uploadInvoice();
    const { model, started, release } = gatedModel();
    const first = processRun(runId, deps(model));
    await started;
    const second = await processRun(runId, deps(model));
    release();
    expect([await first, second]).toEqual([
      { kind: 'extracted' },
      { kind: 'skipped', reason: 'busy' },
    ]);
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it('produces one value set when two workers race for the run', async () => {
    const { runId, versionId } = await uploadInvoice();
    const outcomes = await Promise.all([
      processRun(runId, deps(createFakeModel(), { workerId: 'worker-a' })),
      processRun(runId, deps(createFakeModel(), { workerId: 'worker-b' })),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['extracted', 'skipped']);
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it('re-runs cleanly after a crash between the model answering and the commit', async () => {
    const { runId, versionId } = await uploadInvoice();
    // Worker A claims, gets an answer, and dies before committing: nothing else is written.
    const claim = await claimRun(db, runId, { workerId: 'worker-a', leaseMs: 30_000 });
    expect(claim.kind).toBe('claimed');
    await expireLease(runId);

    await expect(
      processRun(runId, deps(createFakeModel(), { workerId: 'worker-b' })),
    ).resolves.toEqual({
      kind: 'extracted',
    });
    expect((await attemptsOf(runId)).map((attempt) => attempt.outcome)).toEqual([
      'lease_lost',
      'succeeded',
    ]);
    expect(await valuesOf(versionId)).toHaveLength(5);
  });
});

describe('leases and fencing', () => {
  it('re-claims an expired lease, and the stale worker cannot commit', async () => {
    const { runId, versionId } = await uploadInvoice();
    const { model, started, release } = gatedModel();
    const stale = processRun(runId, deps(model, { workerId: 'worker-a' }));
    await started;

    await expireLease(runId);
    await expect(
      processRun(runId, deps(createFakeModel(), { workerId: 'worker-b' })),
    ).resolves.toEqual({
      kind: 'extracted',
    });
    release();
    await expect(stale).resolves.toEqual({ kind: 'discarded', reason: 'lease_lost' });
    expect(await valuesOf(versionId)).toHaveLength(5);
    expect((await attemptsOf(runId)).map((attempt) => attempt.outcome)).toEqual([
      'lease_lost',
      'succeeded',
    ]);
  });

  it('discards the result of a run superseded while it was extracting', async () => {
    const { runId, versionId, documentId } = await uploadInvoice();
    const { model, started, release } = gatedModel();
    const inFlight = processRun(runId, deps(model));
    await started;
    await addVersion(db, documentId, { fileName: 'v2.pdf', bytes: fixture('invoice-001.v2.pdf') });
    release();
    await expect(inFlight).resolves.toEqual({ kind: 'discarded', reason: 'superseded' });
    expect(await valuesOf(versionId)).toEqual([]);
    expect((await attemptsOf(runId))[0]?.outcome).toBe('superseded');
  });

  it('stops a superseded run early through the heartbeat', async () => {
    const { runId, documentId } = await uploadInvoice();
    const { model, started } = gatedModel();
    const inFlight = processRun(runId, deps(model, { heartbeatMs: 25 }));
    await started;
    await addVersion(db, documentId, { fileName: 'v2.pdf', bytes: fixture('invoice-001.v2.pdf') });
    // The gate is never released: only the heartbeat's abort can end this call.
    await expect(inFlight).resolves.toEqual({ kind: 'discarded', reason: 'superseded' });
  });
});

describe('Redis loss and recovery', () => {
  it('recovers a queued run after FLUSHALL: the reconciler re-adds jobId = runId', async () => {
    const { runId, versionId } = await uploadInvoice();
    await queue.add(EXTRACTION_JOB_NAME, { runId }, { jobId: runId });
    await flushRedis();
    expect(await queue.getJob(runId)).toBeUndefined();

    await expect(reconciler.reconcileOnce()).resolves.toBe(1);
    expect(await (await queue.getJob(runId))?.getState()).toBe('waiting');
    await expect(processRun(runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'extracted',
    });
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it('completes a run that was extracting during FLUSHALL, and does not re-add it while leased', async () => {
    const { runId, versionId } = await uploadInvoice();
    const { model, started, release } = gatedModel();
    const inFlight = processRun(runId, deps(model));
    await started;
    await flushRedis();
    await expect(reconciler.reconcileOnce()).resolves.toBe(0);
    release();
    await expect(inFlight).resolves.toEqual({ kind: 'extracted' });
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it('enqueues a run uploaded while Redis was down (no job was ever added)', async () => {
    const { runId } = await uploadInvoice();
    expect(await queue.getJob(runId)).toBeUndefined();
    await expect(reconciler.reconcileOnce()).resolves.toBe(1);
    expect(await queue.getJob(runId)).toBeDefined();
  });

  it('keeps the attempt budget across a flush: Postgres counts the attempts', async () => {
    const { runId } = await uploadInvoice();
    await db.extractionRun.update({ where: { id: runId }, data: { attemptCount: 2 } });
    await flushRedis();
    await reconciler.reconcileOnce();
    const model = createFakeModel({ script: [{ kind: 'fail', code: 'llm_overloaded' }] });
    await expect(processRun(runId, deps(model))).resolves.toEqual({
      kind: 'failed',
      code: 'llm_overloaded',
    });
    const failed = await run(runId);
    expect(failed).toMatchObject({
      status: 'failed',
      attemptCount: 3,
      failureCode: 'llm_overloaded',
    });
    expect(failed.failureMessage).toMatch(/gave up after 3 attempts/u);
  });
});

describe('failures', () => {
  it('backs off on retryable errors, keeps the delay across a flush, then fails', async () => {
    const { runId } = await uploadInvoice();
    const model = createFakeModel({
      script: [
        { kind: 'fail', code: 'llm_overloaded' },
        { kind: 'fail', code: 'llm_rate_limited' },
        { kind: 'fail', code: 'llm_timeout' },
      ],
    });

    const before = Date.now();
    const first = await processRun(runId, deps(model));
    expect(first).toMatchObject({ kind: 'retry', code: 'llm_overloaded' });
    const firstRetry = (await run(runId)).retryAt?.getTime() ?? 0;
    expect(firstRetry - before).toBeGreaterThanOrEqual(1_000);
    expect(firstRetry - before).toBeLessThan(5_000);

    await flushRedis();
    await reconciler.reconcileOnce();
    expect(await (await queue.getJob(runId))?.getState()).toBe('delayed');

    const second = await processRun(runId, deps(model));
    expect(second).toMatchObject({ kind: 'retry', code: 'llm_rate_limited' });
    const secondDelay = ((await run(runId)).retryAt?.getTime() ?? 0) - Date.now();
    expect(secondDelay).toBeGreaterThan(1_500);

    await expect(processRun(runId, deps(model))).resolves.toEqual({
      kind: 'failed',
      code: 'llm_timeout',
    });
    expect((await attemptsOf(runId)).map((attempt) => attempt.outcome)).toEqual([
      'retryable_error',
      'retryable_error',
      'failed',
    ]);
    await expect(run(runId)).resolves.toMatchObject({
      status: 'failed',
      lastErrorCode: 'llm_rate_limited',
    });
  });

  it.each(['llm_refusal', 'llm_truncated', 'llm_auth', 'llm_bad_request'] as const)(
    'fails at once on a permanent error (%s)',
    async (code) => {
      const { runId } = await uploadInvoice();
      const model = createFakeModel({ script: [{ kind: 'fail', code }] });
      await expect(processRun(runId, deps(model))).resolves.toEqual({ kind: 'failed', code });
      await expect(run(runId)).resolves.toMatchObject({
        status: 'failed',
        failureCode: code,
        attemptCount: 1,
      });
    },
  );

  it('fails visibly with llm_not_configured, and a retry succeeds once a model is configured', async () => {
    const { runId, documentId, versionId } = await uploadInvoice();
    await expect(processRun(runId, deps(null))).resolves.toEqual({
      kind: 'failed',
      code: 'llm_not_configured',
    });
    expect((await run(runId)).failureMessage).toMatch(/ANTHROPIC_API_KEY/u);

    const retried = await retryRun(db, documentId);
    if (retried.kind !== 'retried') throw new Error(`expected a retry, got ${retried.kind}`);
    await expect(processRun(retried.runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'extracted',
    });
    expect(await valuesOf(versionId)).toHaveLength(5);
  });

  it('fails visibly with llm_daily_limit once the daily cap on model calls is reached', async () => {
    const model = createFakeModel();
    const first = await uploadInvoice();
    const second = await uploadInvoice();
    await expect(processRun(first.runId, deps(model, { dailyCallLimit: 1 }))).resolves.toEqual({
      kind: 'extracted',
    });
    await expect(processRun(second.runId, deps(model, { dailyCallLimit: 1 }))).resolves.toEqual({
      kind: 'failed',
      code: 'llm_daily_limit',
    });
    expect(model.calls()).toBe(1);
    expect((await run(second.runId)).failureMessage).toMatch(
      /daily limit of 1 model call was reached.*00:00 UTC/u,
    );
    // The document is visibly failed and can be retried once the cap allows it.
    const retried = await retryRun(db, second.documentId);
    expect(retried.kind).toBe('retried');
  });

  it('fails with no_text for a PDF without a text layer, and pdf_unreadable for a broken one', async () => {
    const scan = await uploadInvoice(buildPdf([]));
    await expect(processRun(scan.runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'failed',
      code: 'no_text',
    });
    const broken = await uploadInvoice(new TextEncoder().encode('%PDF-1.7 truncated'));
    await expect(processRun(broken.runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'failed',
      code: 'pdf_unreadable',
    });
  });

  it('turns hallucinated quotes and values outside their quote into gaps, never values', async () => {
    const { runId, versionId } = await uploadInvoice();
    const golden = GOLDEN.find((entry) => entry.id === 'invoice-001.v1');
    const answer = Object.fromEntries(
      Object.entries(golden?.fields ?? {}).map(([key, field]) => [
        key,
        field.status === 'found'
          ? { status: 'found' as const, raw: field.raw, quote: field.quote, note: null }
          : { status: 'not_found' as const, raw: null, quote: null, note: 'absent' },
      ]),
    );
    const model = createFakeModel({
      script: [
        {
          kind: 'respond',
          outputs: {
            ...answer,
            invoice_number: {
              status: 'found',
              raw: 'INV-2025-0847',
              quote: 'Invoice No. INV-2025-0847',
              note: null,
            },
            due_date: {
              status: 'found',
              raw: '2025-12-01',
              quote: 'Due Date: 2025-10-14',
              note: null,
            },
          },
        },
      ],
    });
    await expect(processRun(runId, deps(model))).resolves.toEqual({ kind: 'extracted' });
    const byField = Object.fromEntries(
      (await valuesOf(versionId)).map((value) => [value.fieldKey, value]),
    );
    expect(byField.invoice_number).toMatchObject({
      value: null,
      gapReason: 'quote_not_in_text',
      rejectedQuote: 'Invoice No. INV-2025-0847',
    });
    expect(byField.due_date).toMatchObject({
      value: null,
      gapReason: 'raw_not_in_quote',
      rejectedRaw: '2025-12-01',
    });
    expect(byField.total_amount).toMatchObject({
      gapReason: null,
      value: { amount: '5230.29', currency: 'USD' },
    });
  });
});

describe('graceful shutdown', () => {
  it('returns the run to queued without spending an attempt, and it completes later', async () => {
    const { runId, versionId } = await uploadInvoice();
    const { model, started } = gatedModel();
    const shutdown = new AbortController();
    const inFlight = processRun(runId, deps(model), { signal: shutdown.signal });
    await started;
    shutdown.abort(new Error('shutdown'));

    await expect(inFlight).resolves.toEqual({ kind: 'released' });
    await expect(run(runId)).resolves.toMatchObject({
      status: 'queued',
      attemptCount: 0,
      currentAttemptId: null,
    });
    expect((await attemptsOf(runId))[0]?.outcome).toBe('released');

    await expect(processRun(runId, deps(createFakeModel()))).resolves.toEqual({
      kind: 'extracted',
    });
    expect(await valuesOf(versionId)).toHaveLength(5);
  });
});

describe('BullMQ consumer', () => {
  it('processes a job, re-delaying it to the Postgres retry time after a retryable error', async () => {
    const { runId, versionId } = await uploadInvoice();
    const model = createFakeModel({ script: [{ kind: 'fail', code: 'llm_overloaded' }] });
    const worker = createExtractionWorker({
      redisUrl,
      prefix,
      concurrency: 1,
      logger: silent,
      processor: deps(model, { backoff: { baseMs: 100, maxMs: 100 } }),
    });
    try {
      await queue.add(EXTRACTION_JOB_NAME, { runId }, { jobId: runId });
      const completed = once(worker, 'completed');
      void worker.run();
      const [job, result] = (await completed) as [{ id: string }, string];
      expect(job.id).toBe(runId);
      expect(result).toBe('extracted');
      expect((await attemptsOf(runId)).map((attempt) => attempt.outcome)).toEqual([
        'retryable_error',
        'succeeded',
      ]);
      expect(await valuesOf(versionId)).toHaveLength(5);
      expect(await queue.getJob(runId)).toBeUndefined();
    } finally {
      await worker.close();
    }
  });
});
