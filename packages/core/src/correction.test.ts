import { describe, expect, it } from 'vitest';

import { validateCorrection } from './correction.ts';

describe('validateCorrection', () => {
  it('accepts a canonical value of each type and returns its canonical form', () => {
    expect(validateCorrection('string', '  Meridian   Office ')).toEqual({
      ok: true,
      value: 'Meridian Office',
    });
    expect(validateCorrection('date', '2025-11-13')).toEqual({ ok: true, value: '2025-11-13' });
    expect(validateCorrection('number', '024')).toEqual({ ok: true, value: '24' });
    expect(validateCorrection('percent', '4.20')).toEqual({ ok: true, value: '4.2' });
    expect(validateCorrection('number', '-0.50')).toEqual({ ok: true, value: '-0.5' });
    expect(validateCorrection('money', { amount: '6126.450', currency: 'USD' })).toEqual({
      ok: true,
      value: { amount: '6126.45', currency: 'USD' },
    });
    expect(validateCorrection('money', { amount: '10', currency: null })).toEqual({
      ok: true,
      value: { amount: '10', currency: null },
    });
  });

  it.each([
    ['string', '   ', /empty/u],
    ['string', { amount: '1', currency: null }, /text/u],
    ['date', '2025-02-30', /real date/u],
    ['date', 'March 1, 2025', /yyyy-mm-dd/u],
    ['date', '03/04/2025', /yyyy-mm-dd/u],
    ['number', '1,000', /decimal/u],
    ['number', '12abc', /decimal/u],
    ['number', '', /decimal/u],
    ['percent', '4.2%', /decimal/u],
    ['money', '5230.29', /amount and a currency/u],
    ['money', { amount: '$5,230.29', currency: 'USD' }, /decimal/u],
    ['money', { amount: '1', currency: 'usd' }, /currency code/u],
    ['money', { amount: '1', currency: 'DOLLARS' }, /currency code/u],
    ['date', { amount: '1', currency: null }, /text/u],
  ] as const)('rejects %s %j', (type, value, reason) => {
    const result = validateCorrection(type, value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });

  it('rejects a string longer than the limit', () => {
    const result = validateCorrection('string', 'x'.repeat(1001));
    expect(result).toEqual({ ok: false, reason: 'The value is longer than 1000 characters.' });
  });
});
