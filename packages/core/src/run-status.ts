/** Extraction run states (DESIGN section 4); mirror the `run_status` database enum. */
export const RUN_STATUSES = ['queued', 'extracting', 'extracted', 'failed', 'superseded'] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

/** The statuses a document can show (the brief's list). */
export const DOCUMENT_STATUSES = ['queued', 'extracting', 'extracted', 'failed'] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * A document's status is the status of the latest run of its newest version. That run is never
 * superseded: only runs of older versions are (ADR 0009), so seeing one here is a broken invariant.
 */
export function documentStatus(currentRunStatus: RunStatus): DocumentStatus {
  if (currentRunStatus === 'superseded') {
    throw new Error('Invariant violated: the newest version of a document has a superseded run');
  }
  return currentRunStatus;
}
