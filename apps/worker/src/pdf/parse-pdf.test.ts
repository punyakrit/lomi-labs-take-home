import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { buildPdf } from '../testing/pdf.ts';
import { PARSER_NAME, parsePdf } from './parse-pdf.ts';

const repo = new URL('../../../../', import.meta.url);
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/documents/${name}`, repo)));
const expectedText = (name: string) =>
  readFileSync(new URL(`packages/core/test-fixtures/${name}.txt`, repo), 'utf8');

describe('parsePdf', () => {
  it.each([
    ['invoice-001.pdf', 'invoice-001.v1'],
    ['invoice-001.v2.pdf', 'invoice-001.v2'],
    ['lease-excerpt-001.pdf', 'lease-excerpt-001'],
    ['market-report-excerpt-001.pdf', 'market-report-excerpt-001'],
  ])(
    'produces exactly the stored text for %s (what the core tests and golden file assume)',
    async (file, text) => {
      await expect(parsePdf(fixture(file))).resolves.toEqual({
        text: expectedText(text),
        pageCount: 1,
        parser: PARSER_NAME,
      });
    },
  );

  it('names the pinned parser version', () => {
    const installed = JSON.parse(
      readFileSync(
        new URL('node_modules/unpdf/package.json', new URL('../../', import.meta.url)),
        'utf8',
      ),
    ) as {
      version: string;
    };
    expect(PARSER_NAME).toBe(`unpdf@${installed.version}`);
  });

  it('uses a pdf.js build that cannot evaluate code from a PDF (CVE-2024-4367 class)', () => {
    const bundle = readFileSync(
      new URL('node_modules/unpdf/dist/pdfjs.mjs', new URL('../../', import.meta.url)),
      'utf8',
    );
    expect(bundle).not.toMatch(/new Function\(|\beval\(/u);
  });

  it('fails with pdf_unreadable for bytes that are not a PDF', async () => {
    await expect(
      parsePdf(new TextEncoder().encode('%PDF-1.7 but not really')),
    ).rejects.toMatchObject({
      code: 'pdf_unreadable',
      retryable: false,
    });
  });

  it('fails with no_text for a PDF without a text layer', async () => {
    await expect(parsePdf(buildPdf([]))).rejects.toMatchObject({
      code: 'no_text',
      retryable: false,
    });
  });

  it('reads text from a generated PDF', async () => {
    await expect(
      parsePdf(buildPdf(['Invoice Number: INV-9', 'Total Due: $1.00'])),
    ).resolves.toMatchObject({
      text: 'Invoice Number: INV-9\nTotal Due: $1.00',
    });
  });
});
