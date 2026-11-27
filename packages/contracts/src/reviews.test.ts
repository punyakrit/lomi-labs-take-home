import { describe, expect, it } from 'vitest';

import { reviewRequestSchema } from './reviews.ts';

describe('reviewRequestSchema', () => {
  it('accepts an approval and a correction with the sequence the client last saw', () => {
    expect(reviewRequestSchema.parse({ action: 'approve', expectedSequence: null })).toEqual({
      action: 'approve',
      expectedSequence: null,
    });
    expect(
      reviewRequestSchema.parse({
        action: 'correct',
        value: { amount: '6126.45', currency: 'USD' },
        note: 'per the revised invoice',
        expectedSequence: 12,
      }),
    ).toEqual({
      action: 'correct',
      value: { amount: '6126.45', currency: 'USD' },
      note: 'per the revised invoice',
      expectedSequence: 12,
    });
  });

  it.each([
    ['no expected sequence', { action: 'approve' }],
    ['a correction without a value', { action: 'correct', expectedSequence: null }],
    ['a value on an approval', { action: 'approve', value: 'x', expectedSequence: null }],
    ['an unknown action', { action: 'reject', expectedSequence: null }],
    ['a negative sequence', { action: 'approve', expectedSequence: -1 }],
    ['a fractional sequence', { action: 'approve', expectedSequence: 1.5 }],
    [
      'a note over 2000 characters',
      { action: 'approve', note: 'x'.repeat(2001), expectedSequence: null },
    ],
    [
      'a malformed money value',
      { action: 'correct', value: { amount: 1 }, expectedSequence: null },
    ],
  ])('rejects %s', (_name, body) => {
    expect(reviewRequestSchema.safeParse(body).success).toBe(false);
  });
});
