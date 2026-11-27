import type { ModelCallRecord } from './extraction-model.ts';

/**
 * Why an extraction attempt or run failed (ADR 0011). Retryable codes are transient conditions
 * worth another attempt within the run's budget; permanent codes fail the run at once.
 */
const RETRYABLE_CODES = [
  'llm_rate_limited',
  'llm_overloaded',
  'llm_server_error',
  'llm_timeout',
  'llm_connection',
  /** The response did not match the output schema; another attempt may well succeed. */
  'llm_invalid_output',
] as const;

const PERMANENT_CODES = [
  /** No API key is configured: visible in the UI, and retryable by a user once fixed. */
  'llm_not_configured',
  /** The daily cap on model calls is reached (LLM_DAILY_CALL_LIMIT); retryable by a user later. */
  'llm_daily_limit',
  'llm_auth',
  'llm_bad_request',
  'llm_refusal',
  'llm_truncated',
  'pdf_unreadable',
  'no_text',
  'attempts_exhausted',
  'internal_error',
] as const;

export const FAILURE_CODES = [...RETRYABLE_CODES, ...PERMANENT_CODES] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

const retryable = new Set<FailureCode>(RETRYABLE_CODES);

export function isRetryable(code: FailureCode): boolean {
  return retryable.has(code);
}

/** A classified failure, thrown by adapters (LLM, PDF parser) and recorded on the run. */
export class ExtractionFailure extends Error {
  readonly code: FailureCode;
  readonly retryable: boolean;
  /** The model call, when a response was received before the failure (refusal, truncation). */
  readonly call: ModelCallRecord | null;

  constructor(
    code: FailureCode,
    message: string,
    options: { cause?: unknown; call?: ModelCallRecord | null } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'ExtractionFailure';
    this.code = code;
    this.retryable = isRetryable(code);
    this.call = options.call ?? null;
  }
}

export interface BackoffPolicy {
  readonly baseMs: number;
  readonly maxMs: number;
}

/** Exponential backoff before the next attempt, given how many attempts have been made. */
export function backoffDelayMs(attemptsMade: number, policy: BackoffPolicy): number {
  const exponent = Math.max(0, attemptsMade - 1);
  return Math.min(policy.baseMs * 2 ** exponent, policy.maxMs);
}
