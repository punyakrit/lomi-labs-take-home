import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp, type AppOptions } from './app.ts';
import type { DocumentService } from './services/documents.ts';
import type { ReviewService } from './services/reviews.ts';

const id = '0193a000-0000-7000-8000-000000000001';

const documents = {
  create: vi.fn(),
  addVersion: vi.fn(() => Promise.resolve(null)),
  list: vi.fn(() => Promise.resolve({ documents: [] })),
  get: vi.fn(),
  getVersion: vi.fn(),
  retry: vi.fn(() => Promise.resolve({ kind: 'missing' as const })),
} satisfies DocumentService;
const reviews = {
  review: vi.fn(() => Promise.resolve({ kind: 'missing' as const })),
  progress: vi.fn(),
} satisfies ReviewService;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(options: Partial<AppOptions>) {
  app = await buildApp({ documents, reviews, ...options });
  return app;
}

const limits = {
  uploads: { max: 2, windowMs: 3_600_000 },
  reviews: { max: 3, windowMs: 600_000 },
};
const review = { action: 'approve', expectedSequence: null };

describe('per-IP rate limits on uploads and reviews', () => {
  it('limits uploads, new versions and retries together, then answers 429 problem details', async () => {
    const api = await start({ rateLimits: limits });
    // Rejected uploads count too: the limit runs before the body is read.
    expect((await api.inject({ method: 'POST', url: '/documents' })).statusCode).toBe(415);
    expect((await api.inject({ method: 'POST', url: `/documents/${id}/retry` })).statusCode).toBe(
      404,
    );
    const limited = await api.inject({ method: 'POST', url: `/documents/${id}/versions` });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['content-type']).toMatch(/^application\/problem\+json/u);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.json()).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      detail: expect.stringMatching(/at most 2 uploads or retries per 1 hour/u) as unknown,
    });
    // Reads are never limited, and reviews have their own budget.
    expect((await api.inject({ method: 'GET', url: '/documents' })).statusCode).toBe(200);
    expect(
      (await api.inject({ method: 'POST', url: `/values/${id}/review`, payload: review }))
        .statusCode,
    ).toBe(404);
  });

  it('limits reviews on their own budget', async () => {
    const api = await start({ rateLimits: limits });
    for (let index = 0; index < 3; index += 1) {
      await api.inject({ method: 'POST', url: `/values/${id}/review`, payload: review });
    }
    const limited = await api.inject({
      method: 'POST',
      url: `/values/${id}/review`,
      payload: review,
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ detail: string }>().detail).toMatch(/at most 3 reviews per 10 minutes/u);
  });

  it('ignores X-Forwarded-For unless the proxy hops in front are trusted', async () => {
    const untrusted = await start({ rateLimits: limits });
    const post = (api: FastifyInstance, ip: string) =>
      api.inject({ method: 'POST', url: '/documents', headers: { 'x-forwarded-for': ip } });
    await post(untrusted, '203.0.113.1');
    await post(untrusted, '203.0.113.2');
    // A spoofed header does not buy a new budget.
    expect((await post(untrusted, '203.0.113.3')).statusCode).toBe(429);
    await untrusted.close();

    // Behind a trusted proxy (here the test socket's address), the right-most untrusted
    // X-Forwarded-For entry is the client.
    const trusted = await start({ rateLimits: limits, trustedProxies: '127.0.0.1' });
    await post(trusted, '203.0.113.1');
    await post(trusted, '203.0.113.1');
    expect((await post(trusted, '203.0.113.1')).statusCode).toBe(429);
    expect((await post(trusted, '203.0.113.2')).statusCode).toBe(415);
    // A forged left-most entry is ignored: the proxy-set right-most one decides.
    expect((await post(trusted, '198.51.100.9, 203.0.113.1')).statusCode).toBe(429);
  });

  it('does not limit when no limits are configured', async () => {
    const api = await start({});
    for (let index = 0; index < 5; index += 1) {
      expect((await api.inject({ method: 'POST', url: '/documents' })).statusCode).toBe(415);
    }
  });
});
