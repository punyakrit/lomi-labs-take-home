import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { DOCUMENT_TYPES, isDocumentType } from './document-types.ts';

const fixtures = new URL('../../../fixtures/', import.meta.url);

async function readJson(name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(name, fixtures), 'utf8')) as unknown;
}

describe('DOCUMENT_TYPES', () => {
  it('matches the document types in the fixture manifest', async () => {
    const manifest = (await readJson('documents.json')) as { type: string }[];
    const manifestTypes = [...new Set(manifest.map((document) => document.type))].sort();
    expect(manifestTypes).toEqual([...DOCUMENT_TYPES].sort());
  });

  it('matches the document types that have expected fields', async () => {
    const expected = (await readJson('expected-fields.json')) as Record<string, unknown>;
    expect(Object.keys(expected).sort()).toEqual([...DOCUMENT_TYPES].sort());
  });

  it('narrows strings with isDocumentType', () => {
    expect(isDocumentType('lease')).toBe(true);
    expect(isDocumentType('receipt')).toBe(false);
  });
});
