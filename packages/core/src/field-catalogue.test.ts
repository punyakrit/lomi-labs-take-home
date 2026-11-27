import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { DOCUMENT_TYPES } from './document-types.ts';
import { FIELD_CATALOGUE, FIELD_TYPES, fieldsFor } from './field-catalogue.ts';

const expectedFieldsUrl = new URL('../../../fixtures/expected-fields.json', import.meta.url);

describe('FIELD_CATALOGUE', () => {
  it('matches fixtures/expected-fields.json exactly: keys, types and order', async () => {
    const expected = JSON.parse(await readFile(expectedFieldsUrl, 'utf8')) as Record<
      string,
      { field: string; type: string }[]
    >;
    const actual = Object.fromEntries(
      DOCUMENT_TYPES.map((type) => [
        type,
        fieldsFor(type).map(({ key, type: fieldType }) => ({ field: key, type: fieldType })),
      ]),
    );
    expect(actual).toEqual(expected);
  });

  it('gives every field a label and a description for the prompt', () => {
    for (const fields of Object.values(FIELD_CATALOGUE)) {
      for (const field of fields) {
        expect(field.label.trim()).not.toBe('');
        expect(field.description.trim()).not.toBe('');
        expect(FIELD_TYPES).toContain(field.type);
      }
    }
  });

  it('has unique keys per document type', () => {
    for (const fields of Object.values(FIELD_CATALOGUE)) {
      const keys = fields.map((field) => field.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
