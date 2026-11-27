import { API_OPERATIONS } from '@lomi/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.ts';
import { rejectUndocumentedRoutes } from './http/openapi.ts';
import type { DocumentService } from './services/documents.ts';
import type { ReviewService } from './services/reviews.ts';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const documents = {
  create: vi.fn(),
  addVersion: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  getVersion: vi.fn(),
  retry: vi.fn(),
} satisfies DocumentService;
const reviews = { review: vi.fn(), progress: vi.fn() } satisfies ReviewService;

describe('OpenAPI document and docs page', () => {
  it('documents every operation the full app serves', async () => {
    app = await buildApp({ documents, reviews });
    await app.ready();
    for (const operation of API_OPERATIONS) {
      const url = operation.path.replaceAll(/\{(\w+)\}/gu, ':$1');
      expect(app.hasRoute({ method: operation.method, url }), `${operation.method} ${url}`).toBe(
        true,
      );
    }
  });

  it('refuses a route the document does not describe, so the two cannot drift apart', async () => {
    app = Fastify();
    rejectUndocumentedRoutes(app);
    expect(() => app?.get('/documents/:id', () => ({}))).not.toThrow();
    expect(() => app?.get('/undocumented', () => ({}))).toThrow(
      /GET \/undocumented is not described in the OpenAPI document/u,
    );
    await app.ready();
  });

  it('serves the OpenAPI 3.1 document at /openapi.json with the API version', async () => {
    app = await buildApp({ documents, reviews, apiVersion: '9.8.7' });
    const response = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      openapi: '3.1.0',
      info: { version: '9.8.7' },
      paths: { '/values/{id}/review': { post: { operationId: 'reviewValue' } } },
    });
  });

  it('serves the docs page and its assets locally, without a CDN', async () => {
    app = await buildApp({ documents, reviews });
    const page = await app.inject({ method: 'GET', url: '/docs/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/u);
    expect(page.body).not.toMatch(/https?:\/\/(?:unpkg|cdn|cdnjs)/u);
    const initializer = await app.inject({
      method: 'GET',
      url: '/docs/static/swagger-initializer.js',
    });
    expect(initializer.statusCode).toBe(200);
    const spec = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(spec.json()).toMatchObject({ openapi: '3.1.0' });
  });
});
