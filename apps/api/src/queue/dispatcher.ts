import {
  EXTRACTION_JOB_NAME,
  EXTRACTION_QUEUE,
  extractionJobOptions,
  type ExtractionJob,
} from '@lomi/contracts';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';

export type DispatchOutcome = 'enqueued' | 'deferred';

/**
 * Post-commit fast path for extraction runs (ADR 0004). Best effort: it never throws and is
 * bounded by a timeout. Delivery is guaranteed by the worker's reconciler, not by this.
 */
export interface RunDispatcher {
  dispatch(runId: string): Promise<DispatchOutcome>;
  /**
   * Waits (bounded) for the first Redis connection. Called at startup so early uploads are not
   * deferred needlessly; returns false if Redis is unreachable, which is not fatal.
   */
  waitUntilReady(timeoutMs: number): Promise<boolean>;
  /** Informational only; Redis being down never makes the API unready (ADR 0003). */
  redisReady(): boolean;
  close(): Promise<void>;
}

export interface BullmqDispatcherOptions {
  readonly redisUrl: string;
  readonly prefix: string;
  readonly timeoutMs: number;
  readonly logger: Logger;
}

const CONNECTION_ERROR_LOG_INTERVAL_MS = 30_000;

export function createBullmqDispatcher(options: BullmqDispatcherOptions): RunDispatcher {
  const { logger } = options;
  // enableOfflineQueue: false makes commands fail at once while Redis is unreachable instead of
  // queueing in memory, so an outage cannot stall an upload (BullMQ production guidance).
  // skipWaitingForReady must stay off: BullMQ sends INFO when it initialises, and without the
  // offline queue that fails before the socket is ready and the failed init is cached for good.
  const connection = new Redis(options.redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  let lastConnectionErrorLog = 0;
  connection.on('error', (error) => {
    const now = Date.now();
    if (now - lastConnectionErrorLog < CONNECTION_ERROR_LOG_INTERVAL_MS) return;
    lastConnectionErrorLog = now;
    logger.warn({ err: error }, 'redis unavailable; uploads continue and runs wait in Postgres');
  });

  const queue = new Queue<ExtractionJob, unknown, typeof EXTRACTION_JOB_NAME>(EXTRACTION_QUEUE, {
    connection,
    prefix: options.prefix,
    defaultJobOptions: extractionJobOptions,
  });
  queue.on('error', (error) => {
    logger.warn({ err: error }, 'extraction queue error');
  });

  return {
    async dispatch(runId) {
      if (connection.status !== 'ready') {
        logger.warn(
          { runId, redis: connection.status },
          'redis not connected; run deferred to the worker reconciler',
        );
        return 'deferred';
      }
      try {
        await withTimeout(
          queue.add(EXTRACTION_JOB_NAME, { runId }, { jobId: runId }),
          options.timeoutMs,
        );
        return 'enqueued';
      } catch (error) {
        logger.warn(
          { err: error, runId },
          'could not enqueue run after commit; the worker reconciler will enqueue it',
        );
        return 'deferred';
      }
    },
    async waitUntilReady(timeoutMs) {
      try {
        await withTimeout(queue.waitUntilReady(), timeoutMs);
        return true;
      } catch {
        return false;
      }
    },
    redisReady: () => connection.status === 'ready',
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
