import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';

describe('health routes', () => {
  let app: ReturnType<typeof buildApp> | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('reports liveness and echoes a request id', async () => {
    app = buildApp({ logger: false });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a caller-supplied request id', async () => {
    app = buildApp({ logger: false });
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'trace-123' },
    });
    expect(response.headers['x-request-id']).toBe('trace-123');
  });

  it('is ready when every readiness check passes', async () => {
    app = buildApp({ logger: false, readinessChecks: { postgres: () => Promise.resolve() } });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', checks: { postgres: 'ok' } });
  });

  it('returns 503 and names the failing check when a dependency is down', async () => {
    app = buildApp({
      logger: false,
      readinessChecks: {
        postgres: () => Promise.reject(new Error('connection refused')),
        other: () => Promise.resolve(),
      },
    });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: 'error',
      checks: { postgres: 'error', other: 'ok' },
    });
  });
});
