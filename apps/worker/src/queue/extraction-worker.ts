import {
  type EXTRACTION_JOB_NAME,
  EXTRACTION_QUEUE,
  extractionJobSchema,
  type ExtractionJob,
} from '@lomi/contracts';
import { DelayedError, Worker } from 'bullmq';
import type { Logger } from 'pino';

import { processRun, type RunProcessorDeps } from '../extraction/process-run.ts';

/**
 * The BullMQ consumer. It only translates: job payload in, run outcome out. A retryable failure
 * is re-delayed to the retry time Postgres computed (moveToDelayed + DelayedError), so BullMQ
 * provides the timer while Postgres owns the budget (ADR 0005).
 */
export function createExtractionWorker(deps: {
  redisUrl: string;
  prefix: string;
  concurrency: number;
  processor: RunProcessorDeps;
  logger: Logger;
}): Worker<ExtractionJob, string, typeof EXTRACTION_JOB_NAME> {
  const worker = new Worker<ExtractionJob, string, typeof EXTRACTION_JOB_NAME>(
    EXTRACTION_QUEUE,
    async (job, token, signal) => {
      const { runId } = extractionJobSchema.parse(job.data);
      const outcome = await processRun(runId, deps.processor, { signal });
      if (outcome.kind === 'retry') {
        await job.moveToDelayed(outcome.retryAt.getTime(), token);
        throw new DelayedError();
      }
      return outcome.kind;
    },
    {
      // Workers block on Redis; BullMQ requires maxRetriesPerRequest: null for them.
      connection: { url: deps.redisUrl, maxRetriesPerRequest: null },
      prefix: deps.prefix,
      concurrency: deps.concurrency,
      autorun: false,
      removeOnComplete: { count: 0 },
      removeOnFail: { count: 0 },
    },
  );
  worker.on('error', (error) => {
    deps.logger.warn({ err: error }, 'queue worker error');
  });
  worker.on('failed', (job, error) => {
    deps.logger.warn(
      { err: error, jobId: job?.id },
      'job failed; the reconciler will retry the run',
    );
  });
  return worker;
}
