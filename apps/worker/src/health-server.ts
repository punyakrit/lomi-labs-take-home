import { createServer, type Server } from 'node:http';

export interface HealthProbes {
  /** Liveness: the process is running and not shutting down. */
  readonly live: () => boolean;
  /** Readiness: required dependencies are reachable, plus an informational report. */
  readonly ready: () => Promise<{ ready: boolean; report: Record<string, unknown> }>;
}

/**
 * `/healthz` (liveness, used by the container health check) and `/readyz` (dependencies and the
 * LLM configuration). The worker has no other HTTP surface, so this uses node:http.
 */
export function createHealthServer(probes: HealthProbes): Server {
  return createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'GET' && request.url === '/healthz') {
      const live = probes.live();
      send(live ? 200 : 503, { status: live ? 'ok' : 'error' });
      return;
    }
    if (request.method === 'GET' && request.url === '/readyz') {
      probes.ready().then(
        ({ ready, report }) => {
          send(ready ? 200 : 503, { status: ready ? 'ok' : 'error', ...report });
        },
        () => {
          send(503, { status: 'error' });
        },
      );
      return;
    }
    send(404, { status: 'not_found' });
  });
}
