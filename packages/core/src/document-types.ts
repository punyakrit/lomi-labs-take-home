/** Document types the system extracts, as named in fixtures/documents.json and expected-fields.json. */
export const DOCUMENT_TYPES = ['invoice', 'lease', 'market_report'] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as readonly string[]).includes(value);
}
