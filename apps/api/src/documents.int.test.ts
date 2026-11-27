import { randomUUID } from 'node:crypto';

import {
  documentDetailSchema,
  documentListSchema,
  EXTRACTION_QUEUE,
  versionDetailSchema,
} from '@lomi/contracts';
import { claimRun, createPrismaClient, failRun } from '@lomi/db';
import { testDatabaseUrl, truncateAll } from '@lomi/db/testing';
import { Queue } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { createBullmqDispatcher, type RunDispatcher } from './queue/dispatcher.ts';
import { createDocumentService } from './services/documents.ts';
import { multipartBody, pdfBytes } from './testing/multipart.ts';

const db = createPrismaClient(testDatabaseUrl('api'));
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://localhost:56379';
/** A port nothing listens on: Redis "down". */
const unreachableRedisUrl = 'redis://127.0.0.1:1';
const prefix = `test-${randomUUID()}`;
const silent = pino({ level: 'silent' });

let app: FastifyInstance;
let dispatcher: RunDispatcher;
const queue = new Queue(EXTRACTION_QUEUE, { connection: { url: redisUrl }, prefix });

async function start(options: { redisUrl: string } = { redisUrl }) {
  dispatcher = createBullmqDispatcher({
    redisUrl: options.redisUrl,
    prefix,
    timeoutMs: 1_000,
    logger: silent,
  });
  if (options.redisUrl === redisUrl) expect(await dispatcher.waitUntilReady(5_000)).toBe(true);
  app = await buildApp({ documents: createDocumentService({ db, dispatcher }) });
}

async function upload(fields: Record<string, string>, name: string, label = name) {
  return app.inject({
    method: 'POST',
    url: '/documents',
    ...(await multipartBody(fields, { name, content: pdfBytes(label) })),
  });
}

async function uploadVersion(documentId: string, label: string) {
  return app.inject({
    method: 'POST',
    url: `/documents/${documentId}/versions`,
    ...(await multipartBody({}, { name: `${label}.pdf`, content: pdfBytes(label) })),
  });
}

beforeEach(async () => {
  await truncateAll(db);
  await queue.drain(true);
});

afterEach(async () => {
  await app.close();
  await dispatcher.close();
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await db.$disconnect();
});

describe('POST /documents', () => {
  it('commits the upload, enqueues jobId = runId, and returns before any extraction', async () => {
    await start();
    const response = await upload({ type: 'invoice' }, 'invoice-001.pdf');
    expect(response.statusCode).toBe(201);
    const document = documentDetailSchema.parse(response.json());
    expect(response.headers.location).toBe(`/documents/${document.id}`);
    expect(document).toMatchObject({ type: 'invoice', title: 'invoice-001', status: 'queued' });

    const runId = document.currentVersion.run?.id ?? '';
    const job = await queue.getJob(runId);
    expect(job?.data).toEqual({ runId });
    expect(await job?.getState()).toBe('waiting');

    // Nothing was parsed or extracted on the request path.
    const version = await db.documentVersion.findUniqueOrThrow({
      where: { id: document.currentVersion.id },
    });
    expect(version.parsedText).toBeNull();
    expect(await db.extractionAttempt.count()).toBe(0);
    expect(await db.extractedValue.count()).toBe(0);
  });

  it('succeeds while Redis is down: the run waits in Postgres for the reconciler', async () => {
    await start({ redisUrl: unreachableRedisUrl });
    const startedAt = performance.now();
    const response = await upload({ type: 'lease' }, 'lease.pdf');
    const elapsedMs = performance.now() - startedAt;

    expect(response.statusCode).toBe(201);
    expect(elapsedMs).toBeLessThan(1_500);
    const document = documentDetailSchema.parse(response.json());
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: document.currentVersion.run?.id ?? '' } }),
    ).resolves.toMatchObject({ status: 'queued' });
  });

  it('enqueues nothing when the transaction fails, and leaves no partial rows', async () => {
    await start();
    await db.$executeRawUnsafe(`
      CREATE FUNCTION test_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected failure'; END; $$`);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER test_fail_run_insert BEFORE INSERT ON extraction_run
      FOR EACH ROW EXECUTE FUNCTION test_fail_insert()`);
    try {
      const response = await upload({ type: 'invoice' }, 'invoice.pdf');
      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(await db.document.count()).toBe(0);
      expect(await db.documentVersion.count()).toBe(0);
      expect(await queue.count()).toBe(0);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER test_fail_run_insert ON extraction_run');
      await db.$executeRawUnsafe('DROP FUNCTION test_fail_insert()');
    }
  });
});

describe('POST /documents/:id/versions', () => {
  it('makes the new version current and supersedes the older active run in the same transaction', async () => {
    await start();
    const first = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf', 'v1')).json(),
    );
    const response = await uploadVersion(first.id, 'v2');
    expect(response.statusCode).toBe(201);
    expect(response.headers.location).toBe(`/documents/${first.id}/versions/2`);

    const document = documentDetailSchema.parse(response.json());
    expect(document.status).toBe('queued');
    expect(document.currentVersion.number).toBe(2);
    expect(document.versions.map((version) => [version.number, version.run?.status])).toEqual([
      [2, 'queued'],
      [1, 'superseded'],
    ]);
    expect(await queue.getJob(document.currentVersion.run?.id ?? '')).toBeDefined();
  });

  it('gives concurrent uploads dense, unique version numbers with one active run', async () => {
    await start();
    const first = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf', 'v1')).json(),
    );
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) => uploadVersion(first.id, `c${String(index)}`)),
    );
    expect(responses.map((response) => response.statusCode)).toEqual(Array(6).fill(201));
    const locations = responses.map((response) => String(response.headers.location)).sort();
    expect(locations).toEqual(
      [2, 3, 4, 5, 6, 7].map((n) => `/documents/${first.id}/versions/${String(n)}`),
    );

    const detail = documentDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/documents/${first.id}` })).json(),
    );
    const active = detail.versions.filter((version) => version.run?.status === 'queued');
    expect(active.map((version) => version.number)).toEqual([7]);
  });

  it('returns 404 for an unknown document', async () => {
    await start();
    const response = await uploadVersion(randomUUID(), 'v2');
    expect(response.statusCode).toBe(404);
  });
});

describe('reads', () => {
  it('lists documents with status, current version and progress', async () => {
    await start();
    await upload({ type: 'lease', title: 'Harbor lease' }, 'lease.pdf');
    const list = documentListSchema.parse(
      (await app.inject({ method: 'GET', url: '/documents' })).json(),
    );
    expect(list.documents).toEqual([
      expect.objectContaining({
        title: 'Harbor lease',
        status: 'queued',
        currentVersion: expect.objectContaining({ number: 1 }) as unknown,
        progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 },
        failure: null,
      }),
    ]);
  });

  it('lists a failed document with its failure reason, so the list can offer a retry', async () => {
    await start();
    const created = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'broken.pdf')).json(),
    );
    const claim = await claimRun(db, created.currentVersion.run?.id ?? '', {
      workerId: 'test',
      leaseMs: 30_000,
    });
    if (claim.kind !== 'claimed') throw new Error(claim.kind);
    await failRun(db, {
      runId: created.currentVersion.run?.id ?? '',
      attemptId: claim.attemptId,
      code: 'pdf_unreadable',
      message: 'The file could not be read as a PDF.',
      call: null,
    });
    const list = documentListSchema.parse(
      (await app.inject({ method: 'GET', url: '/documents' })).json(),
    );
    expect(list.documents[0]).toMatchObject({
      status: 'failed',
      failure: { code: 'pdf_unreadable', message: 'The file could not be read as a PDF.' },
    });
  });

  it('serves any version by number, read-only, and 404 for a missing one', async () => {
    await start();
    const first = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf', 'v1')).json(),
    );
    await uploadVersion(first.id, 'v2');

    const v1 = await app.inject({ method: 'GET', url: `/documents/${first.id}/versions/1` });
    expect(v1.statusCode).toBe(200);
    expect(versionDetailSchema.parse(v1.json())).toMatchObject({
      number: 1,
      status: 'superseded',
      text: null,
      values: [],
    });

    const missing = await app.inject({ method: 'GET', url: `/documents/${first.id}/versions/9` });
    expect(missing.statusCode).toBe(404);
  });
});

describe('POST /documents/:id/retry', () => {
  async function failCurrentRun(documentId: string) {
    const document = documentDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/documents/${documentId}` })).json(),
    );
    const runId = document.currentVersion.run?.id ?? '';
    await db.extractionRun.update({
      where: { id: runId },
      data: {
        status: 'failed',
        failureCode: 'llm_not_configured',
        failureMessage: 'No key',
        finishedAt: new Date(),
      },
    });
    return runId;
  }

  it('queues a new run for a failed document and enqueues it, keeping the failed run as history', async () => {
    await start();
    const document = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf')).json(),
    );
    const failedRunId = await failCurrentRun(document.id);
    const failed = documentDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/documents/${document.id}` })).json(),
    );
    expect(failed.status).toBe('failed');
    expect(failed.currentVersion.run).toMatchObject({
      retryable: true,
      failure: { code: 'llm_not_configured' },
    });

    const response = await app.inject({ method: 'POST', url: `/documents/${document.id}/retry` });
    expect(response.statusCode).toBe(202);
    const retried = documentDetailSchema.parse(response.json());
    expect(retried.status).toBe('queued');
    const newRunId = retried.currentVersion.run?.id ?? '';
    expect(newRunId).not.toBe(failedRunId);
    expect(retried.currentVersion.run).toMatchObject({ trigger: 'retry', retryable: false });
    expect(await queue.getJob(newRunId)).toBeDefined();
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: failedRunId } }),
    ).resolves.toMatchObject({ status: 'failed' });
  });

  it('refuses to retry a run that has not failed', async () => {
    await start();
    const document = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf')).json(),
    );
    const response = await app.inject({ method: 'POST', url: `/documents/${document.id}/retry` });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'RUN_NOT_RETRYABLE' });
  });

  it('creates exactly one run when the user double-clicks retry', async () => {
    await start();
    const document = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf')).json(),
    );
    await failCurrentRun(document.id);
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: `/documents/${document.id}/retry` }),
      app.inject({ method: 'POST', url: `/documents/${document.id}/retry` }),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([202, 409]);
    expect(await db.extractionRun.count()).toBe(2);
  });

  it('exposes attempt details on the current run', async () => {
    await start();
    const document = documentDetailSchema.parse(
      (await upload({ type: 'invoice' }, 'invoice.pdf')).json(),
    );
    const runId = document.currentVersion.run?.id ?? '';
    await db.extractionAttempt.create({
      data: {
        runId,
        number: 1,
        workerId: 'w',
        outcome: 'retryable_error',
        model: 'claude-sonnet-5-5',
        errorCode: 'llm_overloaded',
        errorMessage: '529',
        latencyMs: 12,
      },
    });
    const detail = documentDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/documents/${document.id}` })).json(),
    );
    expect(detail.currentVersion.run?.attemptLog).toEqual([
      expect.objectContaining({
        number: 1,
        outcome: 'retryable_error',
        model: 'claude-sonnet-5-5',
        error: { code: 'llm_overloaded', message: '529' },
      }),
    ]);
  });
});
