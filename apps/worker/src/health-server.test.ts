import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { createHealthServer, type HealthProbe } from './health-server.ts';

describe('createHealthServer', () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
  });

  async function start(probe: HealthProbe): Promise<string> {
    const server = createHealthServer(probe);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    close = async () => {
      server.close();
      await once(server, 'close');
    };
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  it('returns 200 with details when healthy', async () => {
    const base = await start(() => ({ healthy: true, details: { queue: 'connected' } }));
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', queue: 'connected' });
  });

  it('returns 503 when unhealthy', async () => {
    const base = await start(() => ({ healthy: false, details: {} }));
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(503);
  });

  it('returns 404 for anything else', async () => {
    const base = await start(() => ({ healthy: true, details: {} }));
    const response = await fetch(`${base}/metrics`);
    expect(response.status).toBe(404);
  });
});
