import { once } from 'node:events';
import { hostname } from 'node:os';

import { EXTRACTION_QUEUE, extractionJobOptions, type ExtractionJob } from '@lomi/contracts';
import { createPrismaClient, modelCallsToday } from '@lomi/db';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';

import { loadConfig } from './config.ts';
import { createHealthServer } from './health-server.ts';
import { selectModel } from './llm/select-model.ts';
import { parsePdf } from './pdf/parse-pdf.ts';
import { createExtractionWorker } from './queue/extraction-worker.ts';
import { createReconciler } from './queue/reconciler.ts';

/** Composition root: configuration, infrastructure, processor, reconciler, health, shutdown. */
const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL, base: { service: 'worker' } });
const workerId = `${hostname()}:${String(process.pid)}`;

const db = createPrismaClient(config.DATABASE_URL);
const { model, status: llm } = selectModel(config);

// The reconciler's producer connection fails fast while Redis is down; the next pass retries.
const redis = new Redis(config.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
redis.on('error', (error) => {
  logger.debug({ err: error }, 'redis connection error');
});
const queue = new Queue<ExtractionJob, unknown, 'extract'>(EXTRACTION_QUEUE, {
  connection: redis,
  prefix: config.BULLMQ_PREFIX,
  defaultJobOptions: extractionJobOptions,
});
queue.on('error', (error) => {
  logger.warn({ err: error }, 'reconciler queue error');
});

const reconciler = createReconciler({
  db,
  queue,
  intervalMs: config.RECONCILE_INTERVAL_MS,
  logger: logger.child({ component: 'reconciler' }),
});

const worker = createExtractionWorker({
  redisUrl: config.REDIS_URL,
  prefix: config.BULLMQ_PREFIX,
  concurrency: config.WORKER_CONCURRENCY,
  logger,
  processor: {
    db,
    model,
    parsePdf,
    workerId,
    leaseMs: config.RUN_LEASE_MS,
    heartbeatMs: config.RUN_HEARTBEAT_MS,
    backoff: { baseMs: config.RETRY_BACKOFF_BASE_MS, maxMs: config.RETRY_BACKOFF_MAX_MS },
    dailyCallLimit: config.LLM_DAILY_CALL_LIMIT,
    logger,
  },
});

let shuttingDown = false;

const health = createHealthServer({
  live: () => !shuttingDown,
  ready: async () => {
    const postgres = await db.$queryRaw`SELECT 1`.then(
      () => 'ok' as const,
      () => 'error' as const,
    );
    const redisStatus = redis.status === 'ready' ? ('ok' as const) : ('error' as const);
    return {
      ready: postgres === 'ok' && redisStatus === 'ok' && !shuttingDown,
      report: {
        checks: { postgres, redis: redisStatus },
        llm: {
          ...llm,
          dailyCallLimit: config.LLM_DAILY_CALL_LIMIT,
          callsToday: postgres === 'ok' ? await modelCallsToday(db) : null,
        },
        workerId,
      },
    };
  },
});

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal, graceMs: config.SHUTDOWN_GRACE_MS }, 'shutting down');
  const deadline = setTimeout(() => {
    logger.error({ timeoutMs: config.SHUTDOWN_TIMEOUT_MS }, 'shutdown timed out, exiting');
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  deadline.unref();
  // In-flight runs get the grace period; then their jobs are cancelled and each releases its
  // lease (run back to queued) before the worker closes.
  const grace = setTimeout(() => {
    logger.info('grace period over: releasing in-flight runs');
    worker.cancelAllJobs('shutdown');
  }, config.SHUTDOWN_GRACE_MS);
  try {
    await reconciler.stop();
    await worker.close();
    clearTimeout(grace);
    await queue.close();
    redis.disconnect();
    await db.$disconnect();
    health.close();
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

health.listen(config.WORKER_HEALTH_PORT, config.WORKER_HEALTH_HOST);
await once(health, 'listening');
logger.info({ workerId, llm, port: config.WORKER_HEALTH_PORT }, 'worker starting');
if (!llm.configured) {
  logger.warn('no LLM configured: runs will fail with llm_not_configured until a key is set');
}

await reconciler.start();
worker.run().catch((error: unknown) => {
  logger.fatal({ err: error }, 'queue worker stopped unexpectedly');
  process.exit(1);
});
logger.info({ concurrency: config.WORKER_CONCURRENCY }, 'worker consuming extraction jobs');
