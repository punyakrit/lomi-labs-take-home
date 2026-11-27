import type { FastifyInstance } from 'fastify';

/** A dependency check for readiness. Resolves when healthy, rejects otherwise. */
export type ReadinessCheck = () => Promise<void>;

type CheckStatus = 'ok' | 'error';

/**
 * `/healthz`: the process is alive. `/readyz`: the process can serve traffic, i.e. every
 * required dependency check passes (Postgres from Step 1; Redis is deliberately not required).
 */
export function registerHealthRoutes(
  app: FastifyInstance,
  readinessChecks: Readonly<Record<string, ReadinessCheck>>,
): void {
  app.get('/healthz', () => ({ status: 'ok' }));

  app.get('/readyz', async (request, reply) => {
    const entries = await Promise.all(
      Object.entries(readinessChecks).map(async ([name, check]): Promise<[string, CheckStatus]> => {
        try {
          await check();
          return [name, 'ok'];
        } catch (error) {
          request.log.warn({ err: error, check: name }, 'readiness check failed');
          return [name, 'error'];
        }
      }),
    );
    const checks = Object.fromEntries(entries);
    const ready = entries.every(([, status]) => status === 'ok');
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'error', checks });
  });
}
