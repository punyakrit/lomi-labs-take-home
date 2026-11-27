import { describe, expect, it } from 'vitest';

import { formatValue, gapReasonText } from './format.ts';

describe('formatValue', () => {
  it('groups money and numbers without floating point and keeps ISO dates', () => {
    expect(formatValue('money', { amount: '6126.45', currency: 'USD' })).toBe('6,126.45 USD');
    expect(formatValue('money', { amount: '-1234567', currency: null })).toBe('-1,234,567');
    expect(formatValue('number', '24')).toBe('24');
    expect(formatValue('number', '12345.678')).toBe('12,345.678');
    expect(formatValue('percent', '4.2')).toBe('4.2%');
    expect(formatValue('date', '2025-11-13')).toBe('2025-11-13');
    expect(formatValue('string', 'Dana Okafor')).toBe('Dana Okafor');
  });

  it('shows nothing for a missing value', () => {
    expect(formatValue('money', null)).toBe('No value');
  });
});

describe('gapReasonText', () => {
  it('explains every gap reason in plain words', () => {
    expect(gapReasonText('not_found')).toBe('Not stated in the document');
    expect(gapReasonText('quote_not_in_text')).toBe('The quoted passage is not in the document');
    expect(gapReasonText('raw_not_in_quote')).toBe('The value is not in the quoted passage');
    expect(gapReasonText('unparseable_value')).toBe('The value could not be read as this type');
    expect(gapReasonText('missing_from_response')).toBe('The model did not answer for this field');
  });
});
