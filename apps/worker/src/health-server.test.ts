import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { createHealthServer, type HealthProbes } from './health-server.ts';

describe('createHealthServer', () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
  });

  async function start(probes: HealthProbes): Promise<string> {
    const server = createHealthServer(probes);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    close = async () => {
      server.close();
      await once(server, 'close');
    };
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${String(port)}`;
  }

  const ready = (value: boolean) => () =>
    Promise.resolve({
      ready: value,
      report: { checks: { postgres: value ? 'ok' : 'error' }, llm: { configured: true } },
    });

  it('reports liveness', async () => {
    const base = await start({ live: () => true, ready: ready(true) });
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('returns 503 while shutting down', async () => {
    const base = await start({ live: () => false, ready: ready(true) });
    expect((await fetch(`${base}/healthz`)).status).toBe(503);
  });

  it('reports readiness with the dependency and LLM report', async () => {
    const base = await start({ live: () => true, ready: ready(false) });
    const response = await fetch(`${base}/readyz`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: 'error',
      checks: { postgres: 'error' },
      llm: { configured: true },
    });
  });

  it('returns 404 for anything else', async () => {
    const base = await start({ live: () => true, ready: ready(true) });
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
  });
});
