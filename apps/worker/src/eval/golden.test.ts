import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { canonicalEquals, fieldsFor, normaliseValue, validateExtraction } from '@lomi/core';
import { describe, expect, it } from 'vitest';

import { GOLDEN, goldenOutputs } from './golden.ts';

const fixtureText: Record<string, string> = {
  'invoice-001.v1': 'invoice-001.v1',
  'invoice-001.v2': 'invoice-001.v2',
  'lease-excerpt-001': 'lease-excerpt-001',
  'market-report-excerpt-001': 'market-report-excerpt-001',
};
const textOf = (id: string) =>
  readFileSync(
    new URL(
      `../../../../packages/core/test-fixtures/${fixtureText[id] ?? id}.txt`,
      import.meta.url,
    ),
    'utf8',
  );

describe('golden file', () => {
  it('covers the three version-1 fixtures and the invoice version 2', () => {
    expect(GOLDEN.map((entry) => entry.id)).toEqual([
      'invoice-001.v1',
      'invoice-001.v2',
      'lease-excerpt-001',
      'market-report-excerpt-001',
    ]);
  });

  describe.each(GOLDEN.map((entry) => [entry.id, entry] as const))('%s', (id, entry) => {
    const text = textOf(id);

    it('describes exactly this parsed text and every catalogue field', () => {
      expect(createHash('sha256').update(text).digest('hex')).toBe(entry.textSha256);
      expect(Object.keys(entry.fields)).toEqual(
        fieldsFor(entry.documentType).map((field) => field.key),
      );
    });

    it('passes our own evidence validation, and each value is the normalised raw text', () => {
      const results = validateExtraction(entry.documentType, goldenOutputs(entry), text);
      for (const result of results) {
        const field = entry.fields[result.fieldKey];
        if (field?.status === 'found') {
          expect(result, result.fieldKey).toMatchObject({ kind: 'found' });
          if (result.kind !== 'found') continue;
          expect(canonicalEquals(result.value, field.value), result.fieldKey).toBe(true);
          const normalised = normaliseValue(result.fieldType, field.raw);
          expect(
            normalised.ok && canonicalEquals(normalised.value, field.value),
            result.fieldKey,
          ).toBe(true);
        } else {
          expect(result, result.fieldKey).toMatchObject({ kind: 'gap', reason: 'not_found' });
        }
      }
    });
  });
});
