import { readFileSync } from 'node:fs';

import type { ExtractionModel } from '@lomi/core';
import {
  addVersion,
  createDocument,
  createPrismaClient,
  getVersion,
  reviewValue,
  type ReviewInput,
} from '@lomi/db';
import { testDatabaseUrl, truncateAll } from '@lomi/db/testing';
import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createFakeModel } from '../llm/fake-model.ts';
import { parsePdf } from '../pdf/parse-pdf.ts';
import { processRun, type RunProcessorDeps } from './process-run.ts';

/**
 * Re-extraction and carry-over through the worker's real path: the fixture PDFs are parsed with
 * unpdf, the fake model answers with the golden values, and processRun commits with carry-over.
 * Concurrent versions are made deterministic with a gate on the model call.
 */

const db = createPrismaClient(testDatabaseUrl('worker'));
const silent = pino({ level: 'silent' });
const repo = new URL('../../../../', import.meta.url);
const fixture = (file: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/documents/${file}`, repo)));

const deps = (model: ExtractionModel = createFakeModel()): RunProcessorDeps => ({
  db,
  model,
  parsePdf,
  workerId: 'worker-a',
  leaseMs: 30_000,
  heartbeatMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 60_000 },
  dailyCallLimit: null,
  logger: silent,
});

function gatedModel() {
  let started: () => void = () => undefined;
  let release: () => void = () => undefined;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = createFakeModel({
    script: [
      {
        kind: 'respond',
        onCall: () => {
          started();
        },
        waitFor: releasePromise,
      },
    ],
  });
  return {
    model,
    started: startedPromise,
    release: () => {
      release();
    },
  };
}

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function uploadV1() {
  return createDocument(db, {
    type: 'invoice',
    title: 'Invoice',
    file: { fileName: 'invoice-001.pdf', bytes: fixture('invoice-001.pdf') },
    trigger: 'upload',
  });
}

async function uploadNext(documentId: string, file = 'invoice-001.v2.pdf') {
  const version = await addVersion(db, documentId, { fileName: file, bytes: fixture(file) });
  if (version === null) throw new Error('document missing');
  return version;
}

async function values(documentId: string, number: number) {
  const version = await getVersion(db, documentId, number);
  if (version === null) throw new Error(`no version ${String(number)}`);
  return Object.fromEntries(version.values.map((value) => [value.fieldKey, value]));
}

async function review(valueId: string, input: ReviewInput) {
  const result = await reviewValue(db, { valueId, expectedSequence: null, review: input });
  if (result.kind !== 'created') throw new Error(`review not created: ${result.kind}`);
  return result;
}

const approve: ReviewInput = { action: 'approve', note: null };

describe('re-extraction of the fixture invoice', () => {
  it('leaves exactly due_date and total_amount pending, with previous values and reviews', async () => {
    const v1 = await uploadV1();
    await expect(processRun(v1.runId, deps())).resolves.toEqual({ kind: 'extracted' });
    const first = await values(v1.documentId, 1);
    for (const key of ['invoice_number', 'issue_date', 'due_date']) {
      await review(first[key]?.id ?? '', approve);
    }
    await review(first.vendor_name?.id ?? '', {
      action: 'correct',
      value: 'Meridian Office Supplies LLC',
      note: 'legal name casing',
    });

    const v2 = await uploadNext(v1.documentId);
    await expect(processRun(v2.runId, deps())).resolves.toEqual({ kind: 'extracted' });
    const second = await values(v1.documentId, 2);

    const state = Object.fromEntries(
      Object.entries(second).map(([key, value]) => [
        key,
        `${value.comparison}/${value.latestReview?.origin ?? 'pending'}`,
      ]),
    );
    expect(state).toEqual({
      invoice_number: 'unchanged/carried_over',
      issue_date: 'unchanged/carried_over',
      due_date: 'changed/pending',
      vendor_name: 'unchanged/carried_over',
      total_amount: 'changed/pending',
    });
    expect(second.due_date).toMatchObject({
      value: '2025-11-13',
      previousValue: {
        versionNumber: 1,
        value: '2025-10-14',
        quote: 'Due Date: 2025-10-14',
        latestReview: { action: 'approve', origin: 'reviewer' },
      },
    });
    expect(second.total_amount).toMatchObject({
      value: { amount: '6126.45', currency: 'USD' },
      previousValue: {
        value: { amount: '5230.29', currency: 'USD' },
        raw: '$5,230.29',
        latestReview: null,
      },
    });
    // The correction carries over: the extraction and its evidence are unchanged.
    expect(second.vendor_name?.latestReview).toMatchObject({
      action: 'correct',
      correctedValue: 'Meridian Office Supplies LLC',
      origin: 'carried_over',
    });
  });

  it('gives v2 no baseline when v2 is uploaded while v1 is still extracting', async () => {
    const v1 = await uploadV1();
    const gate = gatedModel();
    const inFlight = processRun(v1.runId, deps(gate.model));
    await gate.started;
    const v2 = await uploadNext(v1.documentId);
    gate.release();
    await expect(inFlight).resolves.toEqual({ kind: 'discarded', reason: 'superseded' });

    await expect(processRun(v2.runId, deps())).resolves.toEqual({ kind: 'extracted' });
    const second = await values(v1.documentId, 2);
    expect(Object.values(second).map((value) => [value.comparison, value.previousValue])).toEqual(
      Array(5).fill(['new', null]),
    );
    await expect(getVersion(db, v1.documentId, 1)).resolves.toMatchObject({
      run: { status: 'superseded' },
      values: [],
    });
  });

  it('uses v1 as the baseline for v3 when v3 is uploaded while v2 is extracting', async () => {
    const v1 = await uploadV1();
    await processRun(v1.runId, deps());
    const first = await values(v1.documentId, 1);
    const approval = await review(first.invoice_number?.id ?? '', approve);

    const v2 = await uploadNext(v1.documentId);
    const gate = gatedModel();
    const inFlight = processRun(v2.runId, deps(gate.model));
    await gate.started;
    // v3 is the same revised PDF uploaded again: its baseline must still be v1.
    const v3 = await uploadNext(v1.documentId);
    gate.release();
    await expect(inFlight).resolves.toEqual({ kind: 'discarded', reason: 'superseded' });

    await expect(processRun(v3.runId, deps())).resolves.toEqual({ kind: 'extracted' });
    const third = await values(v1.documentId, 3);
    expect(third.invoice_number).toMatchObject({
      comparison: 'unchanged',
      previousValue: { versionNumber: 1, id: first.invoice_number?.id },
      latestReview: { origin: 'carried_over', carriedFromReviewId: approval.reviewId },
    });
    expect(third.due_date).toMatchObject({
      comparison: 'changed',
      previousValue: { versionNumber: 1 },
    });
  });
});
