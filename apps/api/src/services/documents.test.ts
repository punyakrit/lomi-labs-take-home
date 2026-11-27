import { describe, expect, it } from 'vitest';

import { titleFromFileName } from './documents.ts';

describe('titleFromFileName', () => {
  it('drops the .pdf extension', () => {
    expect(titleFromFileName('invoice-001.PDF')).toBe('invoice-001');
  });

  it('falls back when nothing is left', () => {
    expect(titleFromFileName('.pdf')).toBe('Untitled document');
  });
});
