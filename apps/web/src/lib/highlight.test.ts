import { describe, expect, it } from 'vitest';

import { segmentText } from './highlight.ts';

describe('segmentText', () => {
  const text = 'Invoice Number: A-1\nTotal Due: $10.00\n';

  it('splits the text at every quote boundary and says which values cover each piece', () => {
    expect(
      segmentText(text, [
        { id: 'number', start: 0, end: 19 },
        { id: 'total', start: 20, end: 37 },
      ]),
    ).toEqual([
      { text: 'Invoice Number: A-1', valueIds: ['number'], startsValues: ['number'] },
      { text: '\n', valueIds: [], startsValues: [] },
      { text: 'Total Due: $10.00', valueIds: ['total'], startsValues: ['total'] },
      { text: '\n', valueIds: [], startsValues: [] },
    ]);
  });

  it('handles overlapping and nested quotes', () => {
    expect(
      segmentText('abcdef', [
        { id: 'outer', start: 0, end: 6 },
        { id: 'inner', start: 2, end: 4 },
      ]),
    ).toEqual([
      { text: 'ab', valueIds: ['outer'], startsValues: ['outer'] },
      { text: 'cd', valueIds: ['outer', 'inner'], startsValues: ['inner'] },
      { text: 'ef', valueIds: ['outer'], startsValues: [] },
    ]);
  });

  it('ignores ranges outside the text and returns the text whole without ranges', () => {
    expect(segmentText('abc', [{ id: 'x', start: 5, end: 9 }])).toEqual([
      { text: 'abc', valueIds: [], startsValues: [] },
    ]);
    expect(segmentText('', [])).toEqual([]);
  });
});
