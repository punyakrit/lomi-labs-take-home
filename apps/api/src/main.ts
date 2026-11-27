import { createPrismaClient } from '@lomi/db';
import { pino } from 'pino';

import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createBullmqDispatcher } from './queue/dispatcher.ts';
import { createDocumentService } from './services/documents.ts';

/** Composition root: configuration, infrastructure, service, HTTP server, shutdown. */
const config = loadConfig();

const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'api' },
  redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'],
});

const db = createPrismaClient(config.DATABASE_URL);
const dispatcher = createBullmqDispatcher({
  redisUrl: config.REDIS_URL,
  prefix: config.BULLMQ_PREFIX,
  timeoutMs: config.ENQUEUE_TIMEOUT_MS,
  logger: logger.child({ component: 'dispatcher' }),
});

if (!(await dispatcher.waitUntilReady(5_000))) {
  logger.warn('redis not reachable at startup; uploads still work and runs wait in Postgres');
}

const app = await buildApp({
  logger,
  documents: createDocumentService({ db, dispatcher }),
  maxUploadBytes: config.MAX_UPLOAD_BYTES,
  readinessChecks: {
    postgres: {
      required: true,
      check: async () => {
        await db.$queryRaw`SELECT 1`;
      },
    },
    redis: {
      required: false,
      check: () =>
        dispatcher.redisReady() ? Promise.resolve() : Promise.reject(new Error('not connected')),
    },
  },
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down: draining in-flight requests');
  const deadline = setTimeout(() => {
    logger.error({ timeoutMs: config.SHUTDOWN_TIMEOUT_MS }, 'shutdown timed out, exiting');
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  deadline.unref();
  try {
    await app.close();
    await dispatcher.close();
    await db.$disconnect();
    logger.info('shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error({ err: error }, 'shutdown failed');
    process.exit(1);
  }
}

process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});

await app.listen({ host: config.API_HOST, port: config.API_PORT });
