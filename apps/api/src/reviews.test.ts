import type { ReviewedValue } from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.ts';
import type { ReviewOutcome, ReviewService } from './services/reviews.ts';

const valueId = '0193a000-0000-7000-8000-000000000010';
const documentId = '0193a000-0000-7000-8000-000000000001';
const at = '2026-11-27T12:00:00.000Z';

const reviewed: ReviewedValue = {
  id: valueId,
  documentId,
  versionNumber: 2,
  isCurrent: true,
  field: 'total_amount',
  type: 'money',
  label: 'Total amount',
  status: 'found',
  value: { amount: '6126.45', currency: 'USD' },
  effectiveValue: { amount: '6126.45', currency: 'USD' },
  raw: '$6,126.45',
  evidence: { quote: 'Total Due: $6,126.45', start: 10, end: 30, occurrences: 1 },
  gap: null,
  review: {
    state: 'approved',
    current: {
      id: '0193a000-0000-7000-8000-000000000011',
      sequence: 7,
      action: 'approve',
      correctedValue: null,
      note: null,
      origin: 'reviewer',
      carriedFromReviewId: null,
      createdAt: at,
    },
  },
  comparison: 'changed',
  previous: null,
};

function fakeReviews(outcome: ReviewOutcome) {
  const review = vi.fn((_valueId: string, _request: unknown) => Promise.resolve(outcome));
  const service: ReviewService = { review, progress: vi.fn(() => Promise.resolve(null)) };
  return { service, review };
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function post(fake: { service: ReviewService }, body: unknown, id = valueId) {
  app = await buildApp({ reviews: fake.service });
  return app.inject({ method: 'POST', url: `/values/${id}/review`, payload: body as object });
}

describe('POST /values/:id/review', () => {
  it('returns 201 with the value when a review was appended', async () => {
    const service = fakeReviews({ kind: 'created', value: reviewed });
    const response = await post(service, { action: 'approve', expectedSequence: null });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual(reviewed);
    expect(service.review).toHaveBeenCalledWith(valueId, {
      action: 'approve',
      expectedSequence: null,
    });
  });

  it('returns 200 for a replay of an identical review', async () => {
    const response = await post(fakeReviews({ kind: 'replayed', value: reviewed }), {
      action: 'approve',
      expectedSequence: null,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(reviewed);
  });

  it('returns 409 REVIEW_CONFLICT with the value as it is now', async () => {
    const response = await post(fakeReviews({ kind: 'conflict', value: reviewed }), {
      action: 'approve',
      expectedSequence: 3,
    });
    expect(response.statusCode).toBe(409);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/u);
    expect(response.json()).toMatchObject({
      code: 'REVIEW_CONFLICT',
      status: 409,
      value: { id: valueId, review: { current: { sequence: 7 } } },
    });
  });

  it('returns 409 VERSION_NOT_CURRENT for a value of an older version', async () => {
    const response = await post(
      fakeReviews({ kind: 'not_current', versionNumber: 1, currentVersionNumber: 2 }),
      { action: 'approve', expectedSequence: null },
    );
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'VERSION_NOT_CURRENT' });
    expect(response.json<{ detail: string }>().detail).toMatch(/version 1.*version 2/u);
  });

  it('returns 400 naming the value when a correction fails its field type', async () => {
    const response = await post(
      fakeReviews({ kind: 'invalid_value', reason: '"2025-02-30" is not a real date.' }),
      { action: 'correct', value: '2025-02-30', expectedSequence: null },
    );
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'value', message: '"2025-02-30" is not a real date.' }],
    });
  });

  it('rejects a body without expectedSequence before calling the service', async () => {
    const service = fakeReviews({ kind: 'created', value: reviewed });
    const response = await post(service, { action: 'approve' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'expectedSequence' }],
    });
    expect(service.review).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown value and 400 for a malformed id', async () => {
    expect(
      (await post(fakeReviews({ kind: 'missing' }), { action: 'approve', expectedSequence: null }))
        .statusCode,
    ).toBe(404);
    await app?.close();
    expect(
      (
        await post(
          fakeReviews({ kind: 'missing' }),
          { action: 'approve', expectedSequence: null },
          'x',
        )
      ).statusCode,
    ).toBe(400);
  });
});

describe('GET /documents/:id/progress', () => {
  it('returns the counts for the current version, or 404', async () => {
    const progress = {
      documentId,
      versionNumber: 2,
      status: 'extracted' as const,
      pending: 2,
      approved: 0,
      corrected: 0,
      carriedOver: 3,
      total: 5,
    };
    app = await buildApp({
      reviews: { review: vi.fn(), progress: vi.fn(() => Promise.resolve(progress)) },
    });
    const found = await app.inject({ method: 'GET', url: `/documents/${documentId}/progress` });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toEqual(progress);

    await app.close();
    app = await buildApp({ reviews: fakeReviews({ kind: 'missing' }).service });
    const missing = await app.inject({ method: 'GET', url: `/documents/${documentId}/progress` });
    expect(missing.statusCode).toBe(404);
  });
});
