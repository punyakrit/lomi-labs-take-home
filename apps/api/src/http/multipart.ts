import { basename } from 'node:path';

import type { FastifyRequest } from 'fastify';

import { problems } from './problem.ts';

export interface PdfUpload {
  /** Non-file form fields, as strings; validated by the route's zod schema. */
  readonly fields: Readonly<Record<string, string>>;
  readonly file: { readonly fileName: string; readonly bytes: Uint8Array<ArrayBuffer> };
}

const PDF_HEADER = new TextEncoder().encode('%PDF-');
/** pdf.js and most readers accept a header within the first 1024 bytes. */
const PDF_HEADER_WINDOW = 1024;

/**
 * Reads a multipart upload with exactly one file part named `file`, in any field order, enforcing
 * the size limit while streaming (@fastify/multipart throws FST_REQ_FILE_TOO_LARGE). Checks the PDF
 * magic bytes; deeper parsing happens in the worker, where a failure is a visible state (ADR 0010).
 */
export async function readPdfUpload(
  request: FastifyRequest,
  { maxFileBytes }: { maxFileBytes: number },
): Promise<PdfUpload> {
  if (!request.isMultipart()) {
    throw problems.unsupportedMediaType('Send multipart/form-data with a "file" part.');
  }

  const fields: Record<string, string> = {};
  let file: PdfUpload['file'] | undefined;
  const parts = request.parts({
    limits: { fileSize: maxFileBytes, files: 1, fields: 5, fieldSize: 1024, parts: 6 },
  });
  for await (const part of parts) {
    if (part.type === 'file') {
      const buffer = await part.toBuffer();
      if (part.fieldname !== 'file') {
        throw problems.validation(`Unexpected file field "${part.fieldname}"; use "file".`);
      }
      file = { fileName: safeFileName(part.filename), bytes: new Uint8Array(buffer) };
    } else {
      fields[part.fieldname] = typeof part.value === 'string' ? part.value : String(part.value);
    }
  }

  if (file === undefined) {
    throw problems.validation('A PDF file is required.', [
      { path: 'file', message: 'Missing file part' },
    ]);
  }
  if (file.bytes.byteLength === 0) throw problems.validation('The uploaded file is empty.');
  if (!hasPdfHeader(file.bytes)) throw problems.notAPdf();
  return { fields, file };
}

export function hasPdfHeader(bytes: Uint8Array): boolean {
  const window = bytes.subarray(0, PDF_HEADER_WINDOW);
  outer: for (let start = 0; start <= window.length - PDF_HEADER.length; start += 1) {
    for (let offset = 0; offset < PDF_HEADER.length; offset += 1) {
      if (window[start + offset] !== PDF_HEADER[offset]) continue outer;
    }
    return true;
  }
  return false;
}

/** Keeps only the base name, without control characters, at most 255 characters. */
export function safeFileName(name: string): string {
  const base = basename(name.replaceAll('\\', '/'));
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  return (cleaned === '' ? 'document.pdf' : cleaned).slice(0, 255);
}
