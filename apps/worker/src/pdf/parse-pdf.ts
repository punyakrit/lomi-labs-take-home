import { ExtractionFailure } from '@lomi/core';
import { extractText, getDocumentProxy } from 'unpdf';

/** Stored with every version's parsed text (ADR 0010, ADR 0013). Keep in sync with package.json. */
export const PARSER_NAME = 'unpdf@2.2.3';

export interface ParsedPdf {
  readonly text: string;
  readonly pageCount: number;
  readonly parser: string;
}

/**
 * Extracts the text layer, one line per visual line, pages merged.
 * Throws a permanent ExtractionFailure: `pdf_unreadable` (corrupt, encrypted, not a PDF) or
 * `no_text` (no text layer, e.g. a scan).
 */
export async function parsePdf(bytes: Uint8Array): Promise<ParsedPdf> {
  let text: string;
  let pageCount: number;
  try {
    // pdf.js may detach the buffer it is given, so it gets a copy. The bundled pdf.js build has no
    // code-evaluation path (no eval or new Function; asserted by parse-pdf.test.ts).
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: true });
    text = result.text;
    pageCount = result.totalPages;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ExtractionFailure('pdf_unreadable', `The PDF could not be read: ${reason}`, {
      cause: error,
    });
  }
  if (text.trim() === '') {
    throw new ExtractionFailure(
      'no_text',
      'The PDF has no text layer (it may be a scan); OCR is not supported.',
    );
  }
  return { text, pageCount, parser: PARSER_NAME };
}
