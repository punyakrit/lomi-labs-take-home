import { describe, expect, it } from 'vitest';

import { hasPdfHeader, safeFileName } from './multipart.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('hasPdfHeader', () => {
  it('accepts a PDF header at the start or within the first 1024 bytes', () => {
    expect(hasPdfHeader(bytes('%PDF-1.7\n'))).toBe(true);
    expect(hasPdfHeader(bytes(`${' '.repeat(100)}%PDF-1.4`))).toBe(true);
  });

  it('rejects other files and headers beyond the window', () => {
    expect(hasPdfHeader(bytes('GIF89a'))).toBe(false);
    expect(hasPdfHeader(bytes(`${' '.repeat(1100)}%PDF-1.4`))).toBe(false);
    expect(hasPdfHeader(bytes('%PDF'))).toBe(false);
  });
});

describe('safeFileName', () => {
  it('keeps only the base name and strips control characters', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Users\\me\\invoice.pdf')).toBe('invoice.pdf');
    expect(safeFileName('in\u0000voice\n.pdf')).toBe('invoice.pdf');
  });

  it('falls back to a default and caps the length', () => {
    expect(safeFileName('   ')).toBe('document.pdf');
    expect(safeFileName(`${'a'.repeat(300)}.pdf`)).toHaveLength(255);
  });
});
