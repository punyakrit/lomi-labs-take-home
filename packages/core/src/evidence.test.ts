import { describe, expect, it } from 'vitest';

import {
  collapseWhitespace,
  containsNormalised,
  locateQuote,
  normaliseWhitespace,
} from './evidence.ts';

describe('normaliseWhitespace', () => {
  it('turns every run of whitespace into one space and maps positions back', () => {
    const original = 'Total Due:\n   $5,230.29';
    const { text, toOriginal } = normaliseWhitespace(original);
    expect(text).toBe('Total Due: $5,230.29');
    expect(original[toOriginal[text.indexOf('$')] ?? -1]).toBe('$');
    expect(toOriginal).toHaveLength(text.length);
  });

  it('treats non-breaking and other Unicode spaces as whitespace', () => {
    expect(normaliseWhitespace('a  b\r\n\tc').text).toBe('a b c');
  });
});

describe('collapseWhitespace', () => {
  it('collapses and trims', () => {
    expect(collapseWhitespace('  a \n b  ')).toBe('a b');
  });
});

describe('locateQuote', () => {
  const text =
    'TERM. The initial term of this Lease shall be twenty-four (24)\nmonths, commencing on';

  it('finds a quote whose spaces stand for a line break in the text', () => {
    const quote = 'shall be twenty-four (24) months';
    const location = locateQuote(text, quote);
    expect(location).not.toBeNull();
    expect(text.slice(location?.start, location?.end)).toBe('shall be twenty-four (24)\nmonths');
    expect(location?.occurrences).toBe(1);
  });

  it('ignores leading and trailing whitespace in the quote', () => {
    expect(locateQuote(text, '  TERM.  ')).toMatchObject({ start: 0, end: 5 });
  });

  it('is exact and case-sensitive apart from whitespace', () => {
    expect(locateQuote(text, 'term.')).toBeNull();
    expect(locateQuote(text, 'twenty four')).toBeNull();
  });

  it('counts every occurrence and reports the first', () => {
    const location = locateQuote('2025-09-14 and again 2025-09-14', '2025-09-14');
    expect(location).toEqual({ start: 0, end: 10, occurrences: 2 });
  });

  it('counts overlapping occurrences', () => {
    expect(locateQuote('aaa', 'aa')?.occurrences).toBe(2);
  });

  it('returns null for an empty or whitespace-only quote', () => {
    expect(locateQuote(text, '')).toBeNull();
    expect(locateQuote(text, ' \n ')).toBeNull();
  });
});

describe('containsNormalised', () => {
  it('matches across different whitespace on both sides', () => {
    expect(containsNormalised('Total  Due:\n$5,230.29', 'Due: $5,230.29')).toBe(true);
    expect(containsNormalised('Total Due: $5,230.29', '$6,126.45')).toBe(false);
  });

  it('never matches an empty needle', () => {
    expect(containsNormalised('anything', '   ')).toBe(false);
  });
});
