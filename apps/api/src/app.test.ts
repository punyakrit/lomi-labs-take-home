import type { DocumentDetail } from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from './app.ts';
import type { DocumentService } from './services/documents.ts';
import { multipartBody, pdfBytes } from './testing/multipart.ts';

const id = '0193a000-0000-7000-8000-000000000001';
const at = '2026-11-27T12:00:00.000Z';
const run = {
  id: '0193a000-0000-7000-8000-000000000002',
  status: 'queued' as const,
  trigger: 'upload' as const,
  attempts: { made: 0, max: 3 },
  failure: null,
  lastError: null,
  retryAt: null,
  retryable: false,
  queuedAt: at,
  startedAt: null,
  finishedAt: null,
  attemptLog: [],
};
const detail: DocumentDetail = {
  id,
  type: 'invoice',
  title: 'invoice-001',
  status: 'queued',
  createdAt: at,
  updatedAt: at,
  currentVersion: {
    id: '0193a000-0000-7000-8000-000000000003',
    documentId: id,
    number: 1,
    fileName: 'invoice-001.pdf',
    sizeBytes: 10,
    createdAt: at,
    run,
    status: 'queued',
    parser: null,
    values: [],
    progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 },
  },
  versions: [
    {
      id: '0193a000-0000-7000-8000-000000000003',
      number: 1,
      fileName: 'invoice-001.pdf',
      sizeBytes: 10,
      createdAt: at,
      run,
    },
  ],
};

function fakeService(overrides: Partial<DocumentService> = {}): DocumentService {
  return {
    create: vi.fn(() => Promise.resolve(detail)),
    addVersion: vi.fn(() => Promise.resolve(null)),
    list: vi.fn(() => Promise.resolve({ documents: [] })),
    get: vi.fn(() => Promise.resolve(null)),
    getVersion: vi.fn(() => Promise.resolve(null)),
    retry: vi.fn(() => Promise.resolve({ kind: 'missing' as const })),
    ...overrides,
  };
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('health routes', () => {
  it('reports liveness and echoes a request id', async () => {
    app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('keeps a caller-supplied request id', async () => {
    app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'trace-123' },
    });
    expect(response.headers['x-request-id']).toBe('trace-123');
  });

  it('is unready when a required dependency fails', async () => {
    app = await buildApp({
      readinessChecks: {
        postgres: { required: true, check: () => Promise.reject(new Error('connection refused')) },
      },
    });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'error', checks: { postgres: 'error' } });
  });

  it('stays ready when only an optional dependency (Redis) is down, and reports it', async () => {
    app = await buildApp({
      readinessChecks: {
        postgres: { required: true, check: () => Promise.resolve() },
        redis: { required: false, check: () => Promise.reject(new Error('down')) },
      },
    });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', checks: { postgres: 'ok', redis: 'error' } });
  });
});

describe('problem details', () => {
  it('answers unknown routes with a 404 problem', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/u);
    expect(response.json()).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      type: '/problems/not-found',
      instance: '/nope',
    });
  });

  it('rejects a malformed document id with 400 and names the field', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({ method: 'GET', url: '/documents/not-a-uuid' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED', errors: [{ path: 'id' }] });
  });

  it('returns 404 when the document does not exist', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({ method: 'GET', url: `/documents/${id}` });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('turns unexpected errors into a 500 without internals', async () => {
    app = await buildApp({
      documents: fakeService({ list: () => Promise.reject(new Error('secret connection string')) }),
    });
    const response = await app.inject({ method: 'GET', url: '/documents' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(response.body).not.toContain('secret');
  });

  it('treats a response that breaks the contract as a server error, not a client one', async () => {
    app = await buildApp({
      documents: fakeService({
        get: () => Promise.resolve({ ...detail, status: 'bogus' } as unknown as DocumentDetail),
      }),
    });
    const response = await app.inject({ method: 'GET', url: `/documents/${id}` });
    expect(response.statusCode).toBe(500);
  });
});

describe('POST /documents validation', () => {
  it('requires multipart/form-data', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      payload: { type: 'invoice' },
    });
    expect(response.statusCode).toBe(415);
    expect(response.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('requires a file part', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      ...(await multipartBody({ type: 'invoice' })),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'file' }],
    });
  });

  it('requires a known document type', async () => {
    const create = vi.fn(() => Promise.resolve(detail));
    app = await buildApp({ documents: fakeService({ create }) });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      ...(await multipartBody({ type: 'receipt' }, { name: 'a.pdf', content: pdfBytes('a') })),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ path: 'type' }],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a file that is not a PDF by its magic bytes, whatever its name', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      ...(await multipartBody(
        { type: 'invoice' },
        { name: 'fake.pdf', content: 'GIF89a not a pdf' },
      )),
    });
    expect(response.statusCode).toBe(415);
    expect(response.json()).toMatchObject({ code: 'NOT_A_PDF' });
  });

  it('rejects files over the size limit with 413', async () => {
    app = await buildApp({ documents: fakeService(), maxUploadBytes: 64 });
    const response = await app.inject({
      method: 'POST',
      url: '/documents',
      ...(await multipartBody(
        { type: 'invoice' },
        { name: 'big.pdf', content: pdfBytes('x'.repeat(200)) },
      )),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('accepts fields in any order and returns 201 with a Location header', async () => {
    const create = vi.fn(() => Promise.resolve(detail));
    app = await buildApp({ documents: fakeService({ create }) });
    const body = await multipartBody(
      { title: 'Meridian invoice', type: 'invoice' },
      { name: 'invoice-001.pdf', content: pdfBytes('ok') },
    );
    const response = await app.inject({ method: 'POST', url: '/documents', ...body });
    expect(response.statusCode).toBe(201);
    expect(response.headers.location).toBe(`/documents/${id}`);
    expect(create).toHaveBeenCalledWith({
      type: 'invoice',
      title: 'Meridian invoice',
      file: { fileName: 'invoice-001.pdf', bytes: pdfBytes('ok') },
    });
  });
});

describe('POST /documents/:id/retry', () => {
  it('returns 202 with the document when a new run was queued', async () => {
    app = await buildApp({
      documents: fakeService({
        retry: () => Promise.resolve({ kind: 'retried', document: detail }),
      }),
    });
    const response = await app.inject({ method: 'POST', url: `/documents/${id}/retry` });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ id, status: 'queued' });
  });

  it('returns 409 RUN_NOT_RETRYABLE unless the latest run failed', async () => {
    app = await buildApp({
      documents: fakeService({
        retry: () => Promise.resolve({ kind: 'not_retryable', status: 'extracting' }),
      }),
    });
    const response = await app.inject({ method: 'POST', url: `/documents/${id}/retry` });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'RUN_NOT_RETRYABLE' });
    expect(response.json<{ detail: string }>().detail).toMatch(/extracting/u);
  });

  it('returns 404 for an unknown document', async () => {
    app = await buildApp({ documents: fakeService() });
    const response = await app.inject({ method: 'POST', url: `/documents/${id}/retry` });
    expect(response.statusCode).toBe(404);
  });
});
