import {
  documentDetailSchema,
  documentProgressSchema,
  reviewConflictSchema,
  reviewedValueSchema,
  versionDetailSchema,
  type DocumentDetail,
  type ReviewRequest,
  type Value,
} from '@lomi/contracts';
import type { ModelFieldOutput } from '@lomi/core';
import { createPrismaClient } from '@lomi/db';
import { extractForTest, testDatabaseUrl, truncateAll } from '@lomi/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import type { RunDispatcher } from './queue/dispatcher.ts';
import { createDocumentService } from './services/documents.ts';
import { createReviewService } from './services/reviews.ts';
import { multipartBody, pdfBytes } from './testing/multipart.ts';

/**
 * Reviews, carry-over and progress over HTTP against real Postgres. Extraction is simulated with
 * extractForTest (claim, parsed text, validation, the real commit with carry-over); no Redis.
 */

const db = createPrismaClient(testDatabaseUrl('api'));
const noQueue: RunDispatcher = {
  dispatch: () => Promise.resolve('deferred'),
  waitUntilReady: () => Promise.resolve(true),
  redisReady: () => true,
  close: () => Promise.resolve(),
};

let app: FastifyInstance;

beforeEach(async () => {
  await truncateAll(db);
  app = await buildApp({
    documents: createDocumentService({ db, dispatcher: noQueue }),
    reviews: createReviewService({ db }),
  });
});

afterEach(async () => {
  await app.close();
});

afterAll(async () => {
  await db.$disconnect();
});

const found = (raw: string, quote: string): ModelFieldOutput => ({
  status: 'found',
  raw,
  quote,
  note: null,
});

const v1 = {
  text: [
    'MERIDIAN OFFICE SUPPLIES LLC',
    'Invoice Number: INV-2025-0847',
    'Issue Date: 2025-09-14',
    'Due Date: 2025-10-14',
    'Total Due: $5,230.29',
  ].join('\n'),
  outputs: {
    invoice_number: found('INV-2025-0847', 'Invoice Number: INV-2025-0847'),
    issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
    due_date: found('2025-10-14', 'Due Date: 2025-10-14'),
    vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
    total_amount: found('$5,230.29', 'Total Due: $5,230.29'),
  },
};
const v2 = {
  text: [
    'MERIDIAN OFFICE SUPPLIES LLC',
    'INVOICE (REVISED)',
    'Invoice Number: INV-2025-0847',
    'Issue Date: 2025-09-14',
    'Due Date: 2025-11-13',
    'Total Due: $6,126.45',
  ].join('\n'),
  outputs: {
    ...v1.outputs,
    due_date: found('2025-11-13', 'Due Date: 2025-11-13'),
    total_amount: found('$6,126.45', 'Total Due: $6,126.45'),
  },
};

async function getDocument(id: string): Promise<DocumentDetail> {
  const response = await app.inject({ method: 'GET', url: `/documents/${id}` });
  expect(response.statusCode).toBe(200);
  return documentDetailSchema.parse(response.json());
}

/** Uploads a PDF and extracts it with `extraction`; returns the document. */
async function extractedInvoice(): Promise<DocumentDetail> {
  const response = await app.inject({
    method: 'POST',
    url: '/documents',
    ...(await multipartBody({ type: 'invoice' }, { name: 'v1.pdf', content: pdfBytes('v1') })),
  });
  expect(response.statusCode).toBe(201);
  const document = documentDetailSchema.parse(response.json());
  await extractForTest(db, document.currentVersion.run?.id ?? '', v1);
  return getDocument(document.id);
}

async function uploadAndExtractV2(documentId: string): Promise<DocumentDetail> {
  const response = await app.inject({
    method: 'POST',
    url: `/documents/${documentId}/versions`,
    ...(await multipartBody({}, { name: 'v2.pdf', content: pdfBytes('v2') })),
  });
  expect(response.statusCode).toBe(201);
  const queued = documentDetailSchema.parse(response.json());
  await extractForTest(db, queued.currentVersion.run?.id ?? '', v2);
  return getDocument(documentId);
}

const byField = (document: DocumentDetail) =>
  Object.fromEntries(document.currentVersion.values.map((value) => [value.field, value]));

function postReview(valueId: string, body: ReviewRequest | Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/values/${valueId}/review`, payload: body });
}

/** A review request without its sequence: reviewOk sends the one the client last saw. */
type ReviewBody = ReviewRequest extends infer R
  ? R extends unknown
    ? Omit<R, 'expectedSequence'>
    : never
  : never;

async function reviewOk(value: Value, body: ReviewBody) {
  const response = await postReview(value.id, {
    ...body,
    expectedSequence: value.review.current?.sequence ?? null,
  });
  expect(response.statusCode, response.body).toBe(201);
  return reviewedValueSchema.parse(response.json());
}

async function progress(documentId: string) {
  const response = await app.inject({ method: 'GET', url: `/documents/${documentId}/progress` });
  expect(response.statusCode).toBe(200);
  return documentProgressSchema.parse(response.json());
}

describe('reviews and carry-over over HTTP', () => {
  it('carries v1 reviews to v2 and leaves exactly the two changed values pending', async () => {
    const document = await extractedInvoice();
    const first = byField(document);
    for (const key of ['invoice_number', 'issue_date', 'due_date']) {
      const value = first[key];
      if (value === undefined) throw new Error(key);
      await reviewOk(value, { action: 'approve' });
    }
    const vendor = first.vendor_name;
    if (vendor === undefined) throw new Error('vendor_name');
    const corrected = await reviewOk(vendor, {
      action: 'correct',
      value: 'Meridian Office Supplies LLC',
      note: 'legal name casing',
    });
    expect(corrected).toMatchObject({
      value: 'MERIDIAN OFFICE SUPPLIES LLC',
      effectiveValue: 'Meridian Office Supplies LLC',
      review: { state: 'corrected', current: { action: 'correct', origin: 'reviewer' } },
      versionNumber: 1,
      isCurrent: true,
    });

    const after = byField(await uploadAndExtractV2(document.id));
    expect(
      Object.fromEntries(
        Object.entries(after).map(([key, value]) => [key, [value.comparison, value.review.state]]),
      ),
    ).toEqual({
      invoice_number: ['unchanged', 'carried_over'],
      issue_date: ['unchanged', 'carried_over'],
      due_date: ['changed', 'pending'],
      vendor_name: ['unchanged', 'carried_over'],
      total_amount: ['changed', 'pending'],
    });
    expect(after.due_date).toMatchObject({
      value: '2025-11-13',
      review: { current: null },
      previous: {
        versionNumber: 1,
        value: '2025-10-14',
        raw: '2025-10-14',
        quote: 'Due Date: 2025-10-14',
        review: { action: 'approve', origin: 'reviewer' },
      },
    });
    expect(after.total_amount?.previous).toMatchObject({
      value: { amount: '5230.29', currency: 'USD' },
      review: null,
    });
    expect(after.vendor_name).toMatchObject({
      effectiveValue: 'Meridian Office Supplies LLC',
      review: {
        state: 'carried_over',
        current: {
          action: 'correct',
          note: 'legal name casing',
          origin: 'carried_over',
          carriedFromReviewId: corrected.review.current?.id,
        },
      },
      previous: { review: { origin: 'reviewer', action: 'correct' } },
    });
    await expect(progress(document.id)).resolves.toEqual({
      documentId: document.id,
      versionNumber: 2,
      status: 'extracted',
      pending: 2,
      approved: 0,
      corrected: 0,
      carriedOver: 3,
      total: 5,
    });
  });

  it('keeps v1 readable with its reviews, and refuses new reviews on it', async () => {
    const document = await extractedInvoice();
    const v1Value = byField(document).invoice_number;
    if (v1Value === undefined) throw new Error('invoice_number');
    await reviewOk(v1Value, { action: 'approve', note: 'checked' });
    await uploadAndExtractV2(document.id);

    const response = await app.inject({
      method: 'GET',
      url: `/documents/${document.id}/versions/1`,
    });
    const version = versionDetailSchema.parse(response.json());
    expect(version.values.find((value) => value.field === 'invoice_number')).toMatchObject({
      review: { state: 'approved', current: { note: 'checked' } },
    });
    expect(version.run?.retryable).toBe(false);

    const refused = await postReview(v1Value.id, { action: 'approve', expectedSequence: null });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'VERSION_NOT_CURRENT' });
  });

  it('rejects a stale review with REVIEW_CONFLICT and the value as it is now', async () => {
    const document = await extractedInvoice();
    const value = byField(document).issue_date;
    if (value === undefined) throw new Error('issue_date');
    const winner = await reviewOk(value, { action: 'approve' });

    // A second reviewer still looking at the unreviewed value corrects it.
    const stale = await postReview(value.id, {
      action: 'correct',
      value: '2025-09-15',
      expectedSequence: null,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.headers['content-type']).toMatch(/^application\/problem\+json/u);
    const conflict = reviewConflictSchema.parse(stale.json());
    expect(conflict.value.review.current?.sequence).toBe(winner.review.current?.sequence);

    // Deciding again on the current state succeeds.
    const retried = await postReview(value.id, {
      action: 'correct',
      value: '2025-09-15',
      expectedSequence: conflict.value.review.current?.sequence ?? null,
    });
    expect(retried.statusCode).toBe(201);
  });

  it('answers a double submit with one review: 201 then 200, also when concurrent', async () => {
    const document = await extractedInvoice();
    const fields = byField(document);
    const sequential = fields.due_date;
    const concurrent = fields.total_amount;
    if (sequential === undefined || concurrent === undefined) throw new Error('fields');
    const body = { action: 'approve', note: 'ok', expectedSequence: null } as const;

    const first = await postReview(sequential.id, body);
    const second = await postReview(sequential.id, body);
    expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
    expect(second.json()).toEqual(first.json());

    const both = await Promise.all([
      postReview(concurrent.id, body),
      postReview(concurrent.id, body),
    ]);
    expect(both.map((response) => response.statusCode).sort()).toEqual([200, 201]);
    expect(await db.review.count({ where: { valueId: concurrent.id } })).toBe(1);
    expect(await db.review.count({ where: { valueId: sequential.id } })).toBe(1);
  });

  it('validates corrections by field type', async () => {
    const document = await extractedInvoice();
    const total = byField(document).total_amount;
    if (total === undefined) throw new Error('total_amount');
    const response = await postReview(total.id, {
      action: 'correct',
      value: '6,126.45',
      expectedSequence: null,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [
        { path: 'value', message: expect.stringMatching(/amount and a currency/u) as unknown },
      ],
    });
  });

  it('reports progress in every state', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/documents',
      ...(await multipartBody({ type: 'invoice' }, { name: 'p.pdf', content: pdfBytes('p') })),
    });
    const queued = documentDetailSchema.parse(created.json());
    await expect(progress(queued.id)).resolves.toMatchObject({
      status: 'queued',
      pending: 0,
      total: 0,
    });

    await extractForTest(db, queued.currentVersion.run?.id ?? '', v1);
    const fields = byField(await getDocument(queued.id));
    await expect(progress(queued.id)).resolves.toMatchObject({
      status: 'extracted',
      pending: 5,
      approved: 0,
      corrected: 0,
      carriedOver: 0,
      total: 5,
    });

    const [a, b, c] = [fields.invoice_number, fields.issue_date, fields.vendor_name];
    if (a === undefined || b === undefined || c === undefined) throw new Error('fields');
    await reviewOk(a, { action: 'approve' });
    await reviewOk(b, { action: 'approve' });
    await reviewOk(c, { action: 'correct', value: 'Meridian' });
    await expect(progress(queued.id)).resolves.toMatchObject({
      pending: 2,
      approved: 2,
      corrected: 1,
      carriedOver: 0,
      total: 5,
    });

    const unknown = await app.inject({
      method: 'GET',
      url: '/documents/0193a000-0000-7000-8000-000000000000/progress',
    });
    expect(unknown.statusCode).toBe(404);
  });
});
