import { describe, expect, it } from 'vitest';

import { backoffDelayMs, ExtractionFailure, FAILURE_CODES, isRetryable } from './failures.ts';

describe('failure taxonomy', () => {
  it.each([
    'llm_rate_limited',
    'llm_overloaded',
    'llm_server_error',
    'llm_timeout',
    'llm_connection',
    'llm_invalid_output',
  ] as const)('%s is retryable', (code) => {
    expect(isRetryable(code)).toBe(true);
  });

  it.each([
    'llm_not_configured',
    'llm_daily_limit',
    'llm_auth',
    'llm_bad_request',
    'llm_refusal',
    'llm_truncated',
    'pdf_unreadable',
    'no_text',
    'attempts_exhausted',
  ] as const)('%s is permanent', (code) => {
    expect(isRetryable(code)).toBe(false);
  });

  it('classifies every code', () => {
    for (const code of FAILURE_CODES) expect(typeof isRetryable(code)).toBe('boolean');
  });

  it('carries its code, retryability and message', () => {
    const failure = new ExtractionFailure('llm_overloaded', 'Anthropic API overloaded (529)');
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      code: 'llm_overloaded',
      retryable: true,
      message: 'Anthropic API overloaded (529)',
    });
  });
});

describe('backoffDelayMs', () => {
  it('doubles from the base for each attempt already made, up to the cap', () => {
    const policy = { baseMs: 1_000, maxMs: 5_000 };
    expect([1, 2, 3, 4].map((attempt) => backoffDelayMs(attempt, policy))).toEqual([
      1_000, 2_000, 4_000, 5_000,
    ]);
  });
});
