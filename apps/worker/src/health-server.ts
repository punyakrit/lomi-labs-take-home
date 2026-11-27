import { createServer, type Server } from 'node:http';

/** Reports whether the worker is healthy; extended with queue and database state in Step 2. */
export type HealthProbe = () => { healthy: boolean; details: Record<string, unknown> };

/**
 * Minimal HTTP server for container health checks. The worker has no other HTTP surface,
 * so this uses node:http rather than pulling in a framework.
 */
export function createHealthServer(probe: HealthProbe): Server {
  return createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      const { healthy, details } = probe();
      response.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: healthy ? 'ok' : 'error', ...details }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'not_found' }));
  });
}
