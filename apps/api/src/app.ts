import { randomUUID } from 'node:crypto';

import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';

import { registerHealthRoutes, type ReadinessCheck } from './routes/health.ts';

export interface AppOptions {
  logger: FastifyServerOptions['logger'];
  readinessChecks?: Readonly<Record<string, ReadinessCheck>>;
}

const HEALTH_PATHS = new Set(['/healthz', '/readyz']);

/** Builds the HTTP app without listening, so tests can drive it with `inject`. */
export function buildApp({ logger, readinessChecks = {} }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger,
    logController: new LogController({
      requestIdLogLabel: 'requestId',
      // Container health checks poll every few seconds; keep them out of the request log.
      disableRequestLogging: (request) => HEALTH_PATHS.has(request.url),
    }),
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  registerHealthRoutes(app, readinessChecks);
  return app;
}
