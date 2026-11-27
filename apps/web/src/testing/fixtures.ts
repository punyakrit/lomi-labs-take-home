import type {
  DocumentDetail,
  DocumentSummary,
  Review,
  Value,
  VersionDetail,
} from '@lomi/contracts';

/** Builders for contract-shaped test data. Every builder returns a valid object by default. */

const at = '2026-11-27T12:00:00.000Z';
let counter = 0;
const uuid = () => {
  counter += 1;
  return `0193a000-0000-7000-8000-${String(counter).padStart(12, '0')}`;
};

export function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    id: uuid(),
    sequence: 1,
    action: 'approve',
    correctedValue: null,
    note: null,
    origin: 'reviewer',
    carriedFromReviewId: null,
    createdAt: at,
    ...overrides,
  };
}

export function makeValue(overrides: Partial<Value> = {}): Value {
  const review = overrides.review ?? { state: 'pending', current: null };
  return {
    id: uuid(),
    field: 'invoice_number',
    type: 'string',
    label: 'Invoice number',
    status: 'found',
    value: 'INV-2025-0847',
    effectiveValue: 'INV-2025-0847',
    raw: 'INV-2025-0847',
    evidence: { quote: 'Invoice Number: INV-2025-0847', start: 0, end: 29, occurrences: 1 },
    gap: null,
    comparison: 'new',
    previous: null,
    ...overrides,
    review,
  };
}

export function makeGap(overrides: Partial<Value> = {}): Value {
  return makeValue({
    field: 'median_household_income',
    type: 'money',
    label: 'Median household income',
    status: 'gap',
    value: null,
    effectiveValue: null,
    raw: null,
    evidence: null,
    gap: {
      reason: 'not_found',
      detail: 'The document does not state a median household income for the market area.',
      rejectedQuote: null,
      rejectedRaw: null,
    },
    comparison: 'new',
    ...overrides,
  });
}

const run = {
  id: uuid(),
  status: 'extracted' as const,
  trigger: 'upload' as const,
  attempts: { made: 1, max: 3 },
  failure: null,
  lastError: null,
  retryAt: null,
  retryable: false,
  queuedAt: at,
  startedAt: at,
  finishedAt: at,
  attemptLog: [],
};

export function makeVersion(overrides: Partial<VersionDetail> = {}): VersionDetail {
  return {
    id: uuid(),
    documentId: '0193a000-0000-7000-8000-00000000d0c1',
    number: 1,
    fileName: 'invoice-001.pdf',
    sizeBytes: 1000,
    createdAt: at,
    run,
    status: 'extracted',
    parser: 'unpdf@2.2.3',
    text: 'Invoice Number: INV-2025-0847',
    values: [makeValue()],
    progress: { pending: 1, approved: 0, corrected: 0, carriedOver: 0, total: 1 },
    ...overrides,
  };
}

export function makeDocument(overrides: Partial<DocumentDetail> = {}): DocumentDetail {
  const { text: _text, ...currentVersion } = makeVersion();
  return {
    id: '0193a000-0000-7000-8000-00000000d0c1',
    type: 'invoice',
    title: 'Invoice — Meridian Office Supplies',
    status: 'extracted',
    createdAt: at,
    updatedAt: at,
    currentVersion,
    versions: [
      {
        id: currentVersion.id,
        number: 1,
        fileName: 'invoice-001.pdf',
        sizeBytes: 1000,
        createdAt: at,
        run,
      },
    ],
    ...overrides,
  };
}

export function makeSummary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: uuid(),
    type: 'invoice',
    title: 'Invoice',
    status: 'extracted',
    currentVersion: { id: uuid(), number: 1, createdAt: at },
    progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 },
    failure: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}
