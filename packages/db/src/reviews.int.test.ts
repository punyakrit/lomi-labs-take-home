import type { ModelFieldOutput } from '@lomi/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { addVersion, createDocument } from './documents.ts';
import { getProgress, getValue } from './queries.ts';
import { reviewValue, type ReviewInput } from './reviews.ts';
import { extractForTest, testDatabaseUrl, truncateAll } from './testing.ts';

const db = createPrismaClient(testDatabaseUrl('db'));
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`);

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const found = (raw: string, quote: string): ModelFieldOutput => ({
  status: 'found',
  raw,
  quote,
  note: null,
});
const text = [
  'ACME LLC',
  'Invoice Number: A-1',
  'Issue Date: 2025-01-02',
  'Due Date: 2025-02-01',
  'Total Due: $10.00',
].join('\n');
const outputs = {
  invoice_number: found('A-1', 'Invoice Number: A-1'),
  issue_date: found('2025-01-02', 'Issue Date: 2025-01-02'),
  due_date: found('2025-02-01', 'Due Date: 2025-02-01'),
  vendor_name: found('ACME LLC', 'ACME LLC'),
  total_amount: found('$10.00', 'Total Due: $10.00'),
};

/** An extracted invoice; returns its value ids by field. */
async function extractedInvoice() {
  const created = await createDocument(db, {
    type: 'invoice',
    title: 'Invoice',
    file: { fileName: 'a.pdf', bytes: pdf('a') },
    trigger: 'upload',
  });
  await extractForTest(db, created.runId, { text, outputs });
  const values = await db.extractedValue.findMany({ where: { versionId: created.versionId } });
  const ids = Object.fromEntries(values.map((value) => [value.fieldKey, value.id]));
  return { ...created, ids: (key: string) => ids[key] ?? '' };
}

const approve: ReviewInput = { action: 'approve', note: null };

describe('reviewValue', () => {
  it('appends a reviewer review based on no earlier review', async () => {
    const invoice = await extractedInvoice();
    const result = await reviewValue(db, {
      valueId: invoice.ids('invoice_number'),
      expectedSequence: null,
      review: { action: 'approve', note: '  checked against the PDF  ' },
    });
    expect(result).toMatchObject({ kind: 'created' });
    const rows = await db.review.findMany({ where: { valueId: invoice.ids('invoice_number') } });
    expect(rows).toEqual([
      expect.objectContaining({
        action: 'approve',
        origin: 'reviewer',
        note: 'checked against the PDF',
        basedOnSequence: 0n,
        correctedValue: null,
      }),
    ]);
  });

  it('stores a correction in canonical form, validated by the field type', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('total_amount');
    await expect(
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: '6126.45', note: null },
      }),
    ).resolves.toEqual({
      kind: 'invalid_value',
      reason: 'A money correction must be an amount and a currency, not text.',
    });
    expect(await db.review.count()).toBe(0);

    await expect(
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: { amount: '6126.450', currency: 'USD' }, note: '' },
      }),
    ).resolves.toMatchObject({ kind: 'created' });
    await expect(db.review.findFirstOrThrow({ where: { valueId } })).resolves.toMatchObject({
      action: 'correct',
      correctedValue: { amount: '6126.45', currency: 'USD' },
      note: null,
    });
  });

  it('accepts a review based on the latest sequence and rejects a stale one', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('due_date');
    const first = await reviewValue(db, { valueId, expectedSequence: null, review: approve });
    if (first.kind !== 'created') throw new Error(first.kind);

    const correct: ReviewInput = { action: 'correct', value: '2025-03-01', note: null };
    await expect(
      reviewValue(db, { valueId, expectedSequence: first.sequence, review: correct }),
    ).resolves.toMatchObject({ kind: 'created' });
    // Someone who still saw the value unreviewed tries to correct it differently.
    await expect(
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: '2025-04-01', note: null },
      }),
    ).resolves.toMatchObject({ kind: 'conflict' });
    // A sequence that is not the latest is stale too.
    await expect(
      reviewValue(db, { valueId, expectedSequence: first.sequence, review: approve }),
    ).resolves.toMatchObject({ kind: 'conflict' });
    expect(await db.review.count({ where: { valueId } })).toBe(2);
  });

  it('treats a repeated identical request as a replay and writes no second row', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('vendor_name');
    const review: ReviewInput = { action: 'correct', value: 'Acme LLC', note: 'casing' };
    const first = await reviewValue(db, { valueId, expectedSequence: null, review });
    const again = await reviewValue(db, { valueId, expectedSequence: null, review });
    expect(first).toMatchObject({ kind: 'created' });
    expect(again).toEqual({ ...first, kind: 'replayed' });
    // Same intent, written differently: still the same canonical correction.
    await expect(
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: ' Acme   LLC ', note: ' casing ' },
      }),
    ).resolves.toMatchObject({ kind: 'replayed' });
    // A different note is a different review: conflict, not replay.
    await expect(
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: 'Acme LLC', note: 'other' },
      }),
    ).resolves.toMatchObject({ kind: 'conflict' });
    expect(await db.review.count({ where: { valueId } })).toBe(1);
  });

  it('serialises concurrent submissions: one identical pair makes one row', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('issue_date');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        reviewValue(db, { valueId, expectedSequence: null, review: approve }),
      ),
    );
    expect(results.map((result) => result.kind).sort()).toEqual([
      'created',
      'replayed',
      'replayed',
      'replayed',
      'replayed',
    ]);
    expect(await db.review.count({ where: { valueId } })).toBe(1);
  });

  it('lets exactly one of two different concurrent reviews win', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('issue_date');
    const results = await Promise.all([
      reviewValue(db, { valueId, expectedSequence: null, review: approve }),
      reviewValue(db, {
        valueId,
        expectedSequence: null,
        review: { action: 'correct', value: '2025-01-03', note: null },
      }),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['conflict', 'created']);
    expect(await db.review.count({ where: { valueId } })).toBe(1);
  });

  it('refuses reviews on a version that is no longer current', async () => {
    const invoice = await extractedInvoice();
    await addVersion(db, invoice.documentId, { fileName: 'b.pdf', bytes: pdf('b') });
    await expect(
      reviewValue(db, {
        valueId: invoice.ids('invoice_number'),
        expectedSequence: null,
        review: approve,
      }),
    ).resolves.toEqual({ kind: 'not_current', versionNumber: 1, currentVersionNumber: 2 });
    expect(await db.review.count()).toBe(0);
  });

  it('reports a missing value', async () => {
    await expect(
      reviewValue(db, {
        valueId: '0193a000-0000-7000-8000-000000000000',
        expectedSequence: null,
        review: approve,
      }),
    ).resolves.toEqual({ kind: 'missing' });
  });

  it('allows approving or correcting a gap (ADR 0007)', async () => {
    const created = await createDocument(db, {
      type: 'invoice',
      title: 'Gaps',
      file: { fileName: 'g.pdf', bytes: pdf('g') },
      trigger: 'upload',
    });
    await extractForTest(db, created.runId, { text, outputs: {} });
    const gap = await db.extractedValue.findFirstOrThrow({
      where: { versionId: created.versionId, fieldKey: 'due_date' },
    });
    const approved = await reviewValue(db, {
      valueId: gap.id,
      expectedSequence: null,
      review: approve,
    });
    if (approved.kind !== 'created') throw new Error(approved.kind);
    await expect(
      reviewValue(db, {
        valueId: gap.id,
        expectedSequence: approved.sequence,
        review: { action: 'correct', value: '2025-02-01', note: 'stated on page 2' },
      }),
    ).resolves.toMatchObject({ kind: 'created' });
  });
});

describe('getValue and getProgress', () => {
  it('reads one value with its version, effective review and sequence', async () => {
    const invoice = await extractedInvoice();
    const valueId = invoice.ids('total_amount');
    const result = await reviewValue(db, { valueId, expectedSequence: null, review: approve });
    if (result.kind !== 'created') throw new Error(result.kind);
    await expect(getValue(db, valueId)).resolves.toMatchObject({
      id: valueId,
      versionNumber: 1,
      isCurrent: true,
      documentId: invoice.documentId,
      latestReview: { id: result.reviewId, sequence: result.sequence, action: 'approve' },
    });
    await expect(getValue(db, '0193a000-0000-7000-8000-000000000000')).resolves.toBeNull();
  });

  it('counts pending, approved, corrected and carried-over values of the current version', async () => {
    const invoice = await extractedInvoice();
    await expect(getProgress(db, invoice.documentId)).resolves.toMatchObject({
      versionNumber: 1,
      runStatus: 'extracted',
      progress: { pending: 5, approved: 0, corrected: 0, carriedOver: 0, total: 5 },
    });

    await reviewValue(db, {
      valueId: invoice.ids('invoice_number'),
      expectedSequence: null,
      review: approve,
    });
    await reviewValue(db, {
      valueId: invoice.ids('vendor_name'),
      expectedSequence: null,
      review: { action: 'correct', value: 'Acme LLC', note: null },
    });
    await expect(getProgress(db, invoice.documentId)).resolves.toMatchObject({
      progress: { pending: 3, approved: 1, corrected: 1, carriedOver: 0, total: 5 },
    });

    // A new version: queued with no values yet, then extracted with two reviews carried over.
    const v2 = await addVersion(db, invoice.documentId, { fileName: 'b.pdf', bytes: pdf('b') });
    await expect(getProgress(db, invoice.documentId)).resolves.toEqual({
      documentId: invoice.documentId,
      versionNumber: 2,
      runStatus: 'queued',
      progress: { pending: 0, approved: 0, corrected: 0, carriedOver: 0, total: 0 },
    });
    await extractForTest(db, v2?.runId ?? '', { text, outputs });
    await expect(getProgress(db, invoice.documentId)).resolves.toMatchObject({
      versionNumber: 2,
      runStatus: 'extracted',
      progress: { pending: 3, approved: 0, corrected: 0, carriedOver: 2, total: 5 },
    });
    await expect(getProgress(db, '0193a000-0000-7000-8000-000000000000')).resolves.toBeNull();
  });
});
