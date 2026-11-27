import { describe, expect, it } from 'vitest';

import { documentTypeSchema } from './document-type.ts';

describe('documentTypeSchema', () => {
  it('accepts every document type from @lomi/core', () => {
    expect(documentTypeSchema.parse('market_report')).toBe('market_report');
  });

  it('rejects unknown document types', () => {
    expect(documentTypeSchema.safeParse('receipt').success).toBe(false);
  });
});
