import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';

import { registerOpenApi, rejectUndocumentedRoutes } from './http/openapi.ts';
import { registerProblemHandling } from './http/problem.ts';
import { registerDocumentRoutes } from './routes/documents.ts';
import { registerHealthRoutes, type ReadinessCheck } from './routes/health.ts';
import { registerReviewRoutes } from './routes/reviews.ts';
import type { DocumentService } from './services/documents.ts';
import type { ReviewService } from './services/reviews.ts';

export interface AppOptions {
  /** A pino logger; omit to disable logging (tests). */
  readonly logger?: FastifyBaseLogger;
  readonly readinessChecks?: Readonly<Record<string, ReadinessCheck>>;
  /** Omit to build an app without document routes (health-only tests). */
  readonly documents?: DocumentService;
  /** Omit to build an app without review routes. */
  readonly reviews?: ReviewService;
  readonly maxUploadBytes?: number;
  /** Version reported in the OpenAPI document (the API package version). */
  readonly apiVersion?: string;
}

const QUIET_PATHS = new Set(['/healthz', '/readyz']);
const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Builds the HTTP app without listening, so tests can drive it with `inject`. */
export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    ...(options.logger === undefined ? { logger: false } : { loggerInstance: options.logger }),
    logController: new LogController({
      requestIdLogLabel: 'requestId',
      // Container health checks poll every few seconds; keep them out of the request log.
      disableRequestLogging: (request) => QUIET_PATHS.has(request.url),
    }),
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // First, so it sees every route registered after it.
  rejectUndocumentedRoutes(app);
  registerProblemHandling(app);
  registerHealthRoutes(app, options.readinessChecks ?? {});
  await registerOpenApi(app, { version: options.apiVersion ?? '0.0.0' });

  if (options.documents !== undefined) {
    await app.register(multipart);
    registerDocumentRoutes(app, {
      service: options.documents,
      maxUploadBytes: options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
    });
  }
  if (options.reviews !== undefined) registerReviewRoutes(app, { service: options.reviews });
  return app;
}
