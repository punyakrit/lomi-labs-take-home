import { EXTRACTION_JOB_NAME, extractionJobOptions, type ExtractionJob } from '@lomi/contracts';
import { findRunsToReconcile, type PrismaClient } from '@lomi/db';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';

export interface Reconciler {
  /** One pass: makes sure every run that needs work has a job. Returns how many were added. */
  reconcileOnce(): Promise<number>;
  /** Runs a pass now, then every interval. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

const BATCH = 500;

/**
 * The guarantee behind the API's best-effort enqueue (ADR 0004). Postgres says which runs need
 * work: queued ones, and extracting ones whose lease expired. Each is (re-)added with
 * jobId = runId, which BullMQ ignores if the job already exists, and delayed until its retry time
 * so backoff survives a Redis flush. Runs on an in-process timer, not a BullMQ scheduler, because
 * a FLUSHALL would delete the scheduler too.
 */
export function createReconciler(deps: {
  db: PrismaClient;
  queue: Queue<ExtractionJob, unknown, typeof EXTRACTION_JOB_NAME>;
  intervalMs: number;
  logger: Logger;
}): Reconciler {
  const { db, queue, logger } = deps;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<number> | undefined;

  async function reconcileOnce(): Promise<number> {
    const runs = await findRunsToReconcile(db, BATCH);
    const now = Date.now();
    for (const run of runs) {
      const delay = run.retryAt === null ? 0 : Math.max(0, run.retryAt.getTime() - now);
      await queue.add(
        EXTRACTION_JOB_NAME,
        { runId: run.id },
        { ...extractionJobOptions, jobId: run.id, delay },
      );
    }
    if (runs.length > 0) logger.info({ runs: runs.length }, 'reconciler ensured jobs for runs');
    return runs.length;
  }

  async function tick(): Promise<void> {
    if (running !== undefined) return;
    running = reconcileOnce();
    try {
      await running;
    } catch (error) {
      logger.warn({ err: error }, 'reconcile pass failed; retrying on the next interval');
    } finally {
      running = undefined;
    }
  }

  return {
    reconcileOnce,
    async start() {
      await tick();
      timer = setInterval(() => void tick(), deps.intervalMs);
    },
    async stop() {
      clearInterval(timer);
      await running?.catch(() => undefined);
    },
  };
}
