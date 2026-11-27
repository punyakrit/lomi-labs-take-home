import { describe, expect, it } from 'vitest';

import { documentStatus } from './run-status.ts';

describe('documentStatus', () => {
  it.each(['queued', 'extracting', 'extracted', 'failed'] as const)(
    'is %s when the current run is',
    (status) => {
      expect(documentStatus(status)).toBe(status);
    },
  );

  it('rejects a superseded run on the newest version as a broken invariant', () => {
    expect(() => documentStatus('superseded')).toThrow(/invariant/i);
  });
});
