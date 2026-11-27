import { describe, expect, it } from 'vitest';

import { parseCorrection } from './correction-input.ts';

describe('parseCorrection', () => {
  it('accepts what people type and returns the canonical value the API stores', () => {
    expect(parseCorrection('money', { amount: '$6,126.45', currency: 'USD' })).toEqual({
      ok: true,
      value: { amount: '6126.45', currency: 'USD' },
    });
    expect(parseCorrection('money', { amount: '10', currency: '' })).toEqual({
      ok: true,
      value: { amount: '10', currency: null },
    });
    expect(parseCorrection('percent', { text: '4.20 %' })).toEqual({ ok: true, value: '4.2' });
    expect(parseCorrection('number', { text: ' 1,024 ' })).toEqual({ ok: true, value: '1024' });
    expect(parseCorrection('date', { text: '2025-11-13' })).toEqual({
      ok: true,
      value: '2025-11-13',
    });
    expect(parseCorrection('string', { text: '  Meridian   Office ' })).toEqual({
      ok: true,
      value: 'Meridian Office',
    });
  });

  it('rejects input the API would reject, with the reason', () => {
    expect(parseCorrection('date', { text: '2025-02-30' })).toEqual({
      ok: false,
      reason: '"2025-02-30" is not a real date.',
    });
    expect(parseCorrection('number', { text: 'twenty' }).ok).toBe(false);
    expect(parseCorrection('number', { text: '1,00' }).ok).toBe(false);
    expect(parseCorrection('money', { amount: '', currency: 'USD' })).toEqual({
      ok: false,
      reason: 'Enter an amount.',
    });
    expect(parseCorrection('string', { text: '   ' })).toEqual({
      ok: false,
      reason: 'The value is empty.',
    });
  });
});
