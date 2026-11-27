import { describe, expect, it } from 'vitest';

import { canonicalEquals, normaliseValue } from './normalise.ts';

function ok(type: Parameters<typeof normaliseValue>[0], raw: string) {
  const result = normaliseValue(type, raw);
  if (!result.ok) throw new Error(`expected ${raw} to normalise: ${result.reason}`);
  return result.value;
}

function reason(type: Parameters<typeof normaliseValue>[0], raw: string) {
  const result = normaliseValue(type, raw);
  if (result.ok)
    throw new Error(`expected ${raw} to be rejected, got ${JSON.stringify(result.value)}`);
  return result.reason;
}

describe('normaliseValue: string', () => {
  it('collapses whitespace and trims', () => {
    expect(ok('string', '  MERIDIAN OFFICE\nSUPPLIES   LLC ')).toBe('MERIDIAN OFFICE SUPPLIES LLC');
  });

  it('keeps case and punctuation', () => {
    expect(ok('string', 'Eastport-Harborview Submarket')).toBe('Eastport-Harborview Submarket');
  });

  it('rejects an empty value', () => {
    expect(reason('string', ' \n ')).toMatch(/empty/i);
  });
});

describe('normaliseValue: date', () => {
  it.each([
    ['2025-09-14', '2025-09-14'],
    ['March 1, 2025', '2025-03-01'],
    ['March 1 2025', '2025-03-01'],
    ['Mar. 1, 2025', '2025-03-01'],
    ['Sept 30, 2025', '2025-09-30'],
    ['1 March 2025', '2025-03-01'],
    ['1st March, 2025', '2025-03-01'],
    ['February 28, 2027', '2027-02-28'],
    ['2025/03/01', '2025-03-01'],
    ['February 29, 2024', '2024-02-29'],
  ])('reads %s as %s', (raw, canonical) => {
    expect(ok('date', raw)).toBe(canonical);
  });

  it('rejects all-numeric day/month orders as ambiguous instead of guessing', () => {
    expect(reason('date', '03/04/2025')).toMatch(/ambiguous/i);
    expect(reason('date', '14.09.2025')).toMatch(/ambiguous/i);
  });

  it('rejects dates that do not exist', () => {
    expect(reason('date', 'February 29, 2025')).toMatch(/not a real date/i);
    expect(reason('date', '2025-13-01')).toMatch(/not a real date/i);
  });

  it('rejects text that is not a date', () => {
    expect(reason('date', 'Net 30')).toMatch(/not a recognised date/i);
  });
});

describe('normaliseValue: money', () => {
  it.each([
    ['$5,230.29', { amount: '5230.29', currency: 'USD' }],
    ['$1,985', { amount: '1985', currency: 'USD' }],
    ['$2,350.00', { amount: '2350', currency: 'USD' }],
    ['$1,985 per month', { amount: '1985', currency: 'USD' }],
    ['USD 1,000.50', { amount: '1000.5', currency: 'USD' }],
    ['1,000.50 EUR', { amount: '1000.5', currency: 'EUR' }],
    ['€99', { amount: '99', currency: 'EUR' }],
    ['£12.30', { amount: '12.3', currency: 'GBP' }],
    ['-$75.00', { amount: '-75', currency: 'USD' }],
    ['4,815.00', { amount: '4815', currency: null }],
  ])('reads %s', (raw, canonical) => {
    expect(ok('money', raw)).toEqual(canonical);
  });

  it('rejects zero or several amounts', () => {
    expect(reason('money', 'no charge')).toMatch(/no amount/i);
    expect(reason('money', '$589.00 $2,356.00')).toMatch(/more than one amount/i);
  });

  it('rejects malformed digit grouping', () => {
    expect(reason('money', '$1,98,5')).toMatch(/no amount|malformed/i);
  });
});

describe('normaliseValue: number', () => {
  it.each([
    ['24', '24'],
    ['twenty-four (24)', '24'],
    ['24 months', '24'],
    ['1,200', '1200'],
    ['3.50', '3.5'],
    ['007', '7'],
  ])('reads %s as %s', (raw, canonical) => {
    expect(ok('number', raw)).toBe(canonical);
  });

  it('does not read digits inside a hyphenated code as a number', () => {
    expect(reason('number', 'model SD-400')).toMatch(/no number/i);
  });

  it('rejects words without digits and several numbers', () => {
    expect(reason('number', 'twenty-four')).toMatch(/no number/i);
    expect(reason('number', '24 or 36')).toMatch(/more than one number/i);
  });
});

describe('normaliseValue: percent', () => {
  it.each([
    ['4.2%', '4.2'],
    ['3.8 %', '3.8'],
    ['5 percent', '5'],
    ['1.50 per cent', '1.5'],
    ['-0.4%', '-0.4'],
  ])('reads %s as %s', (raw, canonical) => {
    expect(ok('percent', raw)).toBe(canonical);
  });

  it('requires a percent sign or word, so a fraction is never read as a percentage', () => {
    expect(reason('percent', '0.042')).toMatch(/percent/i);
  });

  it('rejects several percentages', () => {
    expect(reason('percent', '4.2% down from 4.9%')).toMatch(/more than one/i);
  });
});

describe('canonicalEquals', () => {
  it('compares strings and money structurally', () => {
    expect(canonicalEquals('2025-09-14', '2025-09-14')).toBe(true);
    expect(canonicalEquals('2025-09-14', '2025-10-14')).toBe(false);
    expect(
      canonicalEquals(
        { amount: '5230.29', currency: 'USD' },
        { amount: '5230.29', currency: 'USD' },
      ),
    ).toBe(true);
    expect(
      canonicalEquals(
        { amount: '5230.29', currency: 'USD' },
        { amount: '5230.29', currency: null },
      ),
    ).toBe(false);
    expect(canonicalEquals('5230.29', { amount: '5230.29', currency: null })).toBe(false);
  });
});
