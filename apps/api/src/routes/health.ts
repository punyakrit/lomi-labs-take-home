import { livenessSchema, readinessSchema } from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';

import { send } from '../http/send.ts';

/**
 * A dependency check for readiness. `required: false` dependencies are reported but never make
 * the API unready: Redis is one, because uploads must work while it is down (ADR 0003).
 */
export interface ReadinessCheck {
  readonly required: boolean;
  /** Resolves when healthy, rejects otherwise. */
  readonly check: () => Promise<void>;
}

type CheckStatus = 'ok' | 'error';

/** `/healthz`: the process is alive. `/readyz`: every required dependency check passes. */
export function registerHealthRoutes(
  app: FastifyInstance,
  readinessChecks: Readonly<Record<string, ReadinessCheck>>,
): void {
  app.get('/healthz', (_request, reply) => send(reply, 200, livenessSchema, { status: 'ok' }));

  app.get('/readyz', async (request, reply) => {
    const results = await Promise.all(
      Object.entries(readinessChecks).map(
        async ([name, { check, required }]): Promise<[string, CheckStatus, boolean]> => {
          try {
            await check();
            return [name, 'ok', required];
          } catch (error) {
            request.log.warn({ err: error, check: name, required }, 'readiness check failed');
            return [name, 'error', required];
          }
        },
      ),
    );
    const checks = Object.fromEntries(results.map(([name, status]) => [name, status]));
    const ready = results.every(([, status, required]) => status === 'ok' || !required);
    return send(reply, ready ? 200 : 503, readinessSchema, {
      status: ready ? 'ok' : 'error',
      checks,
    });
  });
}
