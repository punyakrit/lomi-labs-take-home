import { z } from 'zod';

/**
 * The extraction queue contract shared by the API (producer) and the worker (consumer). Redis
 * holds only `{ runId }` with `jobId = runId` (ADR 0003, ADR 0004).
 */
export const EXTRACTION_QUEUE = 'extraction';
export const EXTRACTION_JOB_NAME = 'extract';

export const extractionJobSchema = z.object({ runId: z.uuid() });

export type ExtractionJob = z.infer<typeof extractionJobSchema>;

/**
 * Finished jobs are removed at once: Postgres keeps the history, and a retained job id would make
 * BullMQ ignore the reconciler re-adding a run that still needs work (ADR 0004). Retry timing
 * lives in Postgres (`extraction_run.retry_at`); the worker delays the job to match it.
 */
export const extractionJobOptions = {
  removeOnComplete: true,
  removeOnFail: true,
} as const;
