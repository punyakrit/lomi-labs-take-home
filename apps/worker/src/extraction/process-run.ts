import {
  backoffDelayMs,
  ExtractionFailure,
  validateExtraction,
  type BackoffPolicy,
  type ExtractionModel,
  type FailureCode,
  type ModelCallRecord,
} from '@lomi/core';
import {
  claimRun,
  commitExtraction,
  failRun,
  loadVersionFile,
  recordFencedAttempt,
  recordParsedText,
  releaseRun,
  renewLease,
  requeueRun,
  reserveModelCall,
  type PrismaClient,
} from '@lomi/db';
import type { Logger } from 'pino';

import type { ParsedPdf } from '../pdf/parse-pdf.ts';

export interface RunProcessorDeps {
  readonly db: PrismaClient;
  /** Null when no API key is configured: runs fail visibly with `llm_not_configured`. */
  readonly model: ExtractionModel | null;
  readonly parsePdf: (bytes: Uint8Array) => Promise<ParsedPdf>;
  readonly workerId: string;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  readonly backoff: BackoffPolicy;
  /** Model calls allowed per UTC day across all workers; null counts without limiting. */
  readonly dailyCallLimit: number | null;
  readonly logger: Logger;
}

export type RunOutcome =
  | { readonly kind: 'skipped'; readonly reason: 'missing' | 'finished' | 'busy' }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'extracted' }
  | { readonly kind: 'failed'; readonly code: FailureCode }
  | { readonly kind: 'retry'; readonly code: FailureCode; readonly retryAt: Date }
  | { readonly kind: 'released' }
  | { readonly kind: 'discarded'; readonly reason: 'superseded' | 'lease_lost' };

class LeaseLost extends Error {
  constructor() {
    super('The run lease was lost or the run was superseded');
    this.name = 'LeaseLost';
  }
}

/**
 * Processes one run (DESIGN sections 4 and 5). Safe to call any number of times for the same run,
 * concurrently, from any worker: the claim decides who works, and the fenced commit decides whose
 * result counts. Only classified failures (ExtractionFailure) are recorded on the run; anything
 * else (database down, a bug) propagates, and lease expiry plus the reconciler recover the run.
 *
 * `signal` is the job's cancellation signal: an abort means shutdown, so the lease is released.
 */
export async function processRun(
  runId: string,
  deps: RunProcessorDeps,
  { signal }: { signal?: AbortSignal } = {},
): Promise<RunOutcome> {
  const { db, logger } = deps;
  const claim = await claimRun(db, runId, { workerId: deps.workerId, leaseMs: deps.leaseMs });
  if (claim.kind === 'exhausted') {
    logger.warn({ runId }, 'run failed: attempts exhausted');
    return { kind: 'exhausted' };
  }
  if (claim.kind !== 'claimed') {
    logger.info({ runId, reason: claim.kind }, 'run not claimed');
    return { kind: 'skipped', reason: claim.kind };
  }

  const { attemptId } = claim;
  const log = logger.child({ runId, attemptId, attempt: claim.attemptNumber });
  log.info({ attemptsMade: claim.attemptsMade, maxAttempts: claim.maxAttempts }, 'run claimed');

  const lease = new AbortController();
  const heartbeat = setInterval(() => {
    renewLease(db, runId, attemptId, deps.leaseMs).then(
      (held) => {
        if (!held) lease.abort(new LeaseLost());
      },
      (error: unknown) => {
        log.warn({ err: error }, 'lease renewal failed; will retry on the next beat');
      },
    );
  }, deps.heartbeatMs);
  const work = signal === undefined ? lease.signal : AbortSignal.any([signal, lease.signal]);
  let call: ModelCallRecord | null = null;

  try {
    const text = claim.parsedText ?? (await parseAndStore(deps, claim.versionId, log));
    work.throwIfAborted();
    if (deps.model === null) {
      throw new ExtractionFailure(
        'llm_not_configured',
        'No LLM is configured (ANTHROPIC_API_KEY is not set). Configure it, then retry.',
      );
    }
    if (!(await reserveModelCall(db, deps.dailyCallLimit))) {
      const limit = String(deps.dailyCallLimit);
      throw new ExtractionFailure(
        'llm_daily_limit',
        `The daily limit of ${limit} model ${deps.dailyCallLimit === 1 ? 'call' : 'calls'} was reached. Retry after 00:00 UTC.`,
      );
    }
    const result = await deps.model.extract(
      { documentType: claim.documentType, text },
      { signal: work },
    );
    call = result.call;
    work.throwIfAborted();

    const values = validateExtraction(claim.documentType, result.outputs, text);
    const outcome = await commitExtraction(db, {
      runId,
      attemptId,
      versionId: claim.versionId,
      values,
      call,
    });
    if (outcome.kind === 'fenced') {
      const reason = await recordFencedAttempt(db, { runId, attemptId, call });
      log.warn({ reason }, 'result discarded: the run moved on during extraction');
      return { kind: 'discarded', reason };
    }
    const gaps = values.filter((value) => value.kind === 'gap').length;
    log.info(
      {
        fields: values.length,
        gaps,
        latencyMs: call.latencyMs,
        baselineVersion: outcome.baselineVersionNumber,
        comparisons: outcome.comparisons,
        carriedOver: outcome.carriedOver,
      },
      'run extracted',
    );
    return { kind: 'extracted' };
  } catch (error) {
    if (lease.signal.aborted) {
      const reason = await recordFencedAttempt(db, { runId, attemptId, call });
      log.warn({ reason }, 'attempt stopped: lease lost or run superseded');
      return { kind: 'discarded', reason };
    }
    if (signal?.aborted === true) {
      const released = await releaseRun(db, { runId, attemptId });
      log.info({ released }, 'attempt stopped by shutdown; run returned to the queue');
      if (released) return { kind: 'released' };
      const reason = await recordFencedAttempt(db, { runId, attemptId, call });
      return { kind: 'discarded', reason };
    }
    if (!(error instanceof ExtractionFailure)) throw error;
    return await recordFailure(deps, {
      runId,
      attemptId,
      claim,
      failure: error,
      call: call ?? error.call,
      log,
    });
  } finally {
    clearInterval(heartbeat);
  }
}

async function parseAndStore(
  deps: RunProcessorDeps,
  versionId: string,
  log: Logger,
): Promise<string> {
  const parsed = await deps.parsePdf(await loadVersionFile(deps.db, versionId));
  const stored = await recordParsedText(deps.db, versionId, parsed);
  log.info({ chars: stored.length, pages: parsed.pageCount, parser: parsed.parser }, 'pdf parsed');
  log.debug({ text: stored }, 'parsed text');
  return stored;
}

async function recordFailure(
  deps: RunProcessorDeps,
  input: {
    runId: string;
    attemptId: string;
    claim: { attemptsMade: number; maxAttempts: number };
    failure: ExtractionFailure;
    call: ModelCallRecord | null;
    log: Logger;
  },
): Promise<RunOutcome> {
  const { runId, attemptId, claim, failure, call, log } = input;
  if (failure.retryable && claim.attemptsMade < claim.maxAttempts) {
    const retryAt = new Date(Date.now() + backoffDelayMs(claim.attemptsMade, deps.backoff));
    const held = await requeueRun(deps.db, {
      runId,
      attemptId,
      code: failure.code,
      message: failure.message,
      retryAt,
      call,
    });
    if (!held) return discard(deps, runId, attemptId, call);
    log.warn({ code: failure.code, retryAt }, 'retryable failure; run requeued with backoff');
    return { kind: 'retry', code: failure.code, retryAt };
  }

  const message = failure.retryable
    ? `${failure.message} (gave up after ${String(claim.attemptsMade)} attempts)`
    : failure.message;
  const held = await failRun(deps.db, { runId, attemptId, code: failure.code, message, call });
  if (!held) return discard(deps, runId, attemptId, call);
  log.warn({ code: failure.code }, 'run failed');
  return { kind: 'failed', code: failure.code };
}

async function discard(
  deps: RunProcessorDeps,
  runId: string,
  attemptId: string,
  call: ModelCallRecord | null,
): Promise<RunOutcome> {
  const reason = await recordFencedAttempt(deps.db, { runId, attemptId, call });
  return { kind: 'discarded', reason };
}
