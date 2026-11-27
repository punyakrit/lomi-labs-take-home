import { describe, expect, it } from 'vitest';

import {
  createDocumentFieldsSchema,
  extractionJobSchema,
  problemSchema,
  valueSchema,
  versionParamsSchema,
} from './index.ts';

describe('request schemas', () => {
  it('trims titles and rejects empty ones', () => {
    expect(createDocumentFieldsSchema.parse({ type: 'lease', title: '  Lease  ' })).toEqual({
      type: 'lease',
      title: 'Lease',
    });
    expect(createDocumentFieldsSchema.safeParse({ type: 'lease', title: '   ' }).success).toBe(
      false,
    );
  });

  it('coerces the version number path parameter and rejects zero', () => {
    const id = '0193a000-0000-7000-8000-000000000000';
    expect(versionParamsSchema.parse({ id, number: '2' })).toEqual({ id, number: 2 });
    expect(versionParamsSchema.safeParse({ id, number: '0' }).success).toBe(false);
  });
});

describe('queue contract', () => {
  it('accepts only a run id', () => {
    expect(extractionJobSchema.safeParse({ runId: 'not-a-uuid' }).success).toBe(false);
    expect(
      extractionJobSchema.parse({ runId: '0193a000-0000-7000-8000-000000000000', extra: 1 }),
    ).toEqual({ runId: '0193a000-0000-7000-8000-000000000000' });
  });
});

describe('response schemas', () => {
  it('describe a gap with its reason and what the model claimed', () => {
    const gap = valueSchema.parse({
      id: '0193a000-0000-7000-8000-000000000001',
      field: 'median_household_income',
      type: 'money',
      label: 'Median household income',
      status: 'gap',
      value: null,
      effectiveValue: null,
      raw: null,
      evidence: null,
      gap: {
        reason: 'quote_not_in_text',
        detail: 'The quoted passage does not appear in the document text.',
        rejectedQuote: 'Median household income: $78,400',
        rejectedRaw: '$78,400',
      },
      review: { state: 'pending', current: null },
      comparison: 'new',
      previous: null,
    });
    expect(gap.gap?.reason).toBe('quote_not_in_text');
  });

  it('describe problem details with a stable code', () => {
    expect(
      problemSchema.safeParse({
        type: '/problems/not-found',
        title: 'Not found',
        status: 404,
        code: 'NOT_FOUND',
      }).success,
    ).toBe(true);
    expect(
      problemSchema.safeParse({ type: 'x', title: 'x', status: 404, code: 'NOPE' }).success,
    ).toBe(false);
  });
});
