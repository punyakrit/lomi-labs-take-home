import type { ModelFieldOutput } from '@lomi/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { addVersion, createDocument } from './documents.ts';
import { getVersion } from './queries.ts';
import { reviewValue } from './reviews.ts';
import { claimRun, commitExtraction } from './runs.ts';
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
const absent: ModelFieldOutput = { status: 'not_found', raw: null, quote: null, note: 'absent' };

/** Invoice text in the shape of the fixture: v2 changes the due date and the total. */
const v1Text = [
  'MERIDIAN OFFICE SUPPLIES LLC',
  'Invoice Number: INV-2025-0847',
  'Issue Date: 2025-09-14',
  'Due Date: 2025-10-14',
  'Total Due: $5,230.29',
].join('\n');
const v2Text = [
  'MERIDIAN OFFICE SUPPLIES LLC',
  'INVOICE (REVISED)',
  'Invoice Number: INV-2025-0847',
  'Issue Date: 2025-09-14',
  'Due Date: 2025-11-13',
  'Two additional chairs.',
  'Total Due: $6,126.45',
].join('\n');

const v1Outputs = {
  invoice_number: found('INV-2025-0847', 'Invoice Number: INV-2025-0847'),
  issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
  due_date: found('2025-10-14', 'Due Date: 2025-10-14'),
  vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
  total_amount: found('$5,230.29', 'Total Due: $5,230.29'),
};
const v2Outputs = {
  // A different but equivalent quote for the invoice number.
  invoice_number: found('INV-2025-0847', 'INV-2025-0847'),
  issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
  due_date: found('2025-11-13', 'Due Date: 2025-11-13'),
  vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
  total_amount: found('$6,126.45', 'Total Due: $6,126.45'),
};

async function newInvoice() {
  return createDocument(db, {
    type: 'invoice',
    title: 'Invoice',
    file: { fileName: 'v1.pdf', bytes: pdf('v1') },
    trigger: 'upload',
  });
}

async function nextVersion(documentId: string, label: string) {
  const version = await addVersion(db, documentId, { fileName: `${label}.pdf`, bytes: pdf(label) });
  if (version === null) throw new Error('document missing');
  return version;
}

async function valuesOf(documentId: string, number: number) {
  const version = await getVersion(db, documentId, number);
  if (version === null) throw new Error(`no version ${String(number)}`);
  return Object.fromEntries(version.values.map((value) => [value.fieldKey, value]));
}

async function approve(valueId: string) {
  const result = await reviewValue(db, {
    valueId,
    expectedSequence: null,
    review: { action: 'approve', note: null },
  });
  if (result.kind !== 'created') throw new Error(`expected created, got ${result.kind}`);
  return result;
}

describe('carry-over in the extraction commit (ADR 0008)', () => {
  it('carries reviews of unchanged values and leaves exactly the changed ones pending', async () => {
    const v1 = await newInvoice();
    await extractForTest(db, v1.runId, { text: v1Text, outputs: v1Outputs });
    const before = await valuesOf(v1.documentId, 1);
    for (const key of ['invoice_number', 'issue_date', 'due_date']) {
      await approve(before[key]?.id ?? '');
    }
    const correction = await reviewValue(db, {
      valueId: before.vendor_name?.id ?? '',
      expectedSequence: null,
      review: { action: 'correct', value: 'Meridian Office Supplies LLC', note: 'casing' },
    });
    expect(correction.kind).toBe('created');
    const reviewed = await valuesOf(v1.documentId, 1);

    const v2 = await nextVersion(v1.documentId, 'v2');
    await extractForTest(db, v2.runId, { text: v2Text, outputs: v2Outputs });
    const after = await valuesOf(v1.documentId, 2);

    expect(
      Object.fromEntries(
        Object.entries(after).map(([key, value]) => [
          key,
          [value.comparison, value.latestReview?.origin ?? 'pending'],
        ]),
      ),
    ).toEqual({
      invoice_number: ['unchanged', 'carried_over'],
      issue_date: ['unchanged', 'carried_over'],
      due_date: ['changed', 'pending'],
      vendor_name: ['unchanged', 'carried_over'],
      total_amount: ['changed', 'pending'],
    });

    // Every v2 value links to its v1 value, and shows the v1 review.
    for (const key of Object.keys(after)) {
      expect(after[key]?.previousValue).toMatchObject({ id: before[key]?.id, versionNumber: 1 });
    }
    expect(after.total_amount?.previousValue).toMatchObject({
      value: { amount: '5230.29', currency: 'USD' },
      quote: 'Total Due: $5,230.29',
      latestReview: null,
    });
    expect(after.due_date?.previousValue?.latestReview).toMatchObject({
      action: 'approve',
      origin: 'reviewer',
    });

    // The carried review is a new row on the v2 value pointing at the v1 review it copies.
    expect(after.vendor_name?.latestReview).toMatchObject({
      action: 'correct',
      correctedValue: 'Meridian Office Supplies LLC',
      note: 'casing',
      origin: 'carried_over',
      carriedFromReviewId: reviewed.vendor_name?.latestReview?.id,
    });
    expect(await db.review.count({ where: { valueId: after.invoice_number?.id ?? '' } })).toBe(1);
  });

  it('never carries a gap, even an approved one', async () => {
    const v1 = await newInvoice();
    await extractForTest(db, v1.runId, {
      text: v1Text,
      outputs: { ...v1Outputs, due_date: absent },
    });
    const before = await valuesOf(v1.documentId, 1);
    await approve(before.due_date?.id ?? '');

    const v2 = await nextVersion(v1.documentId, 'v2');
    await extractForTest(db, v2.runId, {
      text: v1Text,
      outputs: { ...v1Outputs, due_date: absent },
    });
    const after = await valuesOf(v1.documentId, 2);
    expect(after.due_date).toMatchObject({
      comparison: 'not_comparable',
      gapReason: 'not_found',
      latestReview: null,
      previousValue: { id: before.due_date?.id, gapReason: 'not_found' },
    });
  });

  it('carries a carried review again, pointing at the review it copies', async () => {
    const v1 = await newInvoice();
    await extractForTest(db, v1.runId, { text: v1Text, outputs: v1Outputs });
    const first = await valuesOf(v1.documentId, 1);
    await approve(first.invoice_number?.id ?? '');

    const v2 = await nextVersion(v1.documentId, 'v2');
    await extractForTest(db, v2.runId, { text: v1Text, outputs: v1Outputs });
    const v3 = await nextVersion(v1.documentId, 'v3');
    await extractForTest(db, v3.runId, { text: v1Text, outputs: v1Outputs });

    const second = await valuesOf(v1.documentId, 2);
    const third = await valuesOf(v1.documentId, 3);
    expect(third.invoice_number?.latestReview).toMatchObject({
      origin: 'carried_over',
      carriedFromReviewId: second.invoice_number?.latestReview?.id,
    });
    expect(third.invoice_number?.previousValue?.id).toBe(second.invoice_number?.id);
  });

  it('gives v2 no baseline when it supersedes v1 while v1 is extracting', async () => {
    const v1 = await newInvoice();
    const claim = await claimRun(db, v1.runId, { workerId: 'w', leaseMs: 30_000 });
    expect(claim.kind).toBe('claimed');
    const v2 = await nextVersion(v1.documentId, 'v2');
    await extractForTest(db, v2.runId, { text: v2Text, outputs: v2Outputs });

    const after = await valuesOf(v1.documentId, 2);
    expect(Object.values(after).map((value) => [value.comparison, value.previousValue])).toEqual(
      Array(5).fill(['new', null]),
    );
    // The fenced v1 attempt can no longer commit anything.
    if (claim.kind !== 'claimed') return;
    await expect(
      commitExtraction(db, {
        runId: v1.runId,
        attemptId: claim.attemptId,
        versionId: v1.versionId,
        values: [],
        call: {
          model: 'fake',
          prompt: {},
          rawResponse: {},
          stopReason: 'end_turn',
          requestId: null,
          inputTokens: 0,
          outputTokens: 0,
          usage: null,
          latencyMs: 0,
        },
      }),
    ).resolves.toEqual({ kind: 'fenced' });
  });

  it('uses v1 as the baseline for v3 when v3 supersedes v2 while v2 is extracting', async () => {
    const v1 = await newInvoice();
    await extractForTest(db, v1.runId, { text: v1Text, outputs: v1Outputs });
    const first = await valuesOf(v1.documentId, 1);
    const approval = await approve(first.issue_date?.id ?? '');

    const v2 = await nextVersion(v1.documentId, 'v2');
    expect((await claimRun(db, v2.runId, { workerId: 'w', leaseMs: 30_000 })).kind).toBe('claimed');
    const v3 = await nextVersion(v1.documentId, 'v3');
    const result = await extractForTest(db, v3.runId, { text: v2Text, outputs: v2Outputs });
    expect(result).toEqual({
      kind: 'committed',
      baselineVersionNumber: 1,
      carriedOver: 1,
      comparisons: { new: 0, unchanged: 3, changed: 2, not_comparable: 0 },
    });

    const third = await valuesOf(v1.documentId, 3);
    expect(third.issue_date).toMatchObject({
      comparison: 'unchanged',
      previousValue: { id: first.issue_date?.id, versionNumber: 1 },
      latestReview: { origin: 'carried_over', carriedFromReviewId: approval.reviewId },
    });
    await expect(getVersion(db, v1.documentId, 2)).resolves.toMatchObject({
      values: [],
      run: { status: 'superseded' },
    });
  });

  it('commits a first version with every value new and nothing carried', async () => {
    const v1 = await newInvoice();
    const result = await extractForTest(db, v1.runId, { text: v1Text, outputs: v1Outputs });
    expect(result).toEqual({
      kind: 'committed',
      baselineVersionNumber: null,
      carriedOver: 0,
      comparisons: { new: 5, unchanged: 0, changed: 0, not_comparable: 0 },
    });
  });
});
