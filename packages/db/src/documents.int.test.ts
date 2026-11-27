import { createHash } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { addVersion, createDocument } from './documents.ts';
import { getDocument, getVersion, listDocuments } from './queries.ts';
import { testDatabaseUrl, truncateAll } from './testing.ts';

const db = createPrismaClient(testDatabaseUrl('db'));
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`);
const file = (label: string) => ({ fileName: `${label}.pdf`, bytes: pdf(label) });

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const counts = async () => ({
  documents: await db.document.count(),
  versions: await db.documentVersion.count(),
  files: await db.versionFile.count(),
  runs: await db.extractionRun.count(),
});

describe('createDocument', () => {
  it('writes the document, version 1, its file and a queued run', async () => {
    const created = await createDocument(db, {
      type: 'lease',
      title: 'Lease',
      file: file('lease'),
      trigger: 'upload',
    });
    expect(created).toMatchObject({ versionNumber: 1, supersededRunIds: [] });
    const version = await db.documentVersion.findUniqueOrThrow({
      where: { id: created.versionId },
      include: { file: true, runs: true, document: true },
    });
    expect(version.document).toMatchObject({
      type: 'lease',
      title: 'Lease',
      latestVersionNumber: 1,
    });
    expect(version).toMatchObject({ number: 1, fileName: 'lease.pdf', parsedText: null });
    expect(version.sha256).toBe(createHash('sha256').update(pdf('lease')).digest('hex'));
    expect(Buffer.from(version.file?.bytes ?? [])).toEqual(Buffer.from(pdf('lease')));
    expect(version.runs).toEqual([
      expect.objectContaining({
        id: created.runId,
        status: 'queued',
        trigger: 'upload',
        attemptCount: 0,
      }),
    ]);
  });

  it('is one transaction: a failure at the last insert leaves nothing behind', async () => {
    await db.$executeRawUnsafe(`
      CREATE FUNCTION test_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected failure'; END; $$`);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER test_fail_run_insert BEFORE INSERT ON extraction_run
      FOR EACH ROW EXECUTE FUNCTION test_fail_insert()`);
    try {
      await expect(
        createDocument(db, { type: 'invoice', title: 'x', file: file('x'), trigger: 'upload' }),
      ).rejects.toThrow(/injected failure/u);
      expect(await counts()).toEqual({ documents: 0, versions: 0, files: 0, runs: 0 });
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER test_fail_run_insert ON extraction_run');
      await db.$executeRawUnsafe('DROP FUNCTION test_fail_insert()');
    }
  });
});

describe('addVersion', () => {
  it('returns null for an unknown document and writes nothing', async () => {
    await expect(
      addVersion(db, '0193a000-0000-7000-8000-000000000000', file('x')),
    ).resolves.toBeNull();
    expect(await counts()).toEqual({ documents: 0, versions: 0, files: 0, runs: 0 });
  });

  it('creates the next version with a queued run and supersedes active runs of older versions', async () => {
    const first = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('v1'),
      trigger: 'upload',
    });
    const second = await addVersion(db, first.documentId, file('v2'));
    expect(second).toMatchObject({ versionNumber: 2, supersededRunIds: [first.runId] });

    const firstRun = await db.extractionRun.findUniqueOrThrow({ where: { id: first.runId } });
    expect(firstRun).toMatchObject({
      status: 'superseded',
      currentAttemptId: null,
      leaseExpiresAt: null,
    });
    expect(firstRun.finishedAt).toBeInstanceOf(Date);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: second?.runId ?? '' } }),
    ).resolves.toMatchObject({
      status: 'queued',
    });
  });

  it('supersedes a run that is extracting, fencing out its worker', async () => {
    const first = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('v1'),
      trigger: 'upload',
    });
    await db.extractionRun.update({
      where: { id: first.runId },
      data: {
        status: 'extracting',
        attemptCount: 1,
        currentAttemptId: '0193a000-0000-7000-8000-00000000000a',
        leaseExpiresAt: new Date(Date.now() + 30_000),
        startedAt: new Date(),
      },
    });
    const second = await addVersion(db, first.documentId, file('v2'));
    expect(second?.supersededRunIds).toEqual([first.runId]);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: first.runId } }),
    ).resolves.toMatchObject({
      status: 'superseded',
      currentAttemptId: null,
    });
  });

  it('leaves finished runs of older versions untouched', async () => {
    const first = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('v1'),
      trigger: 'upload',
    });
    await db.extractionRun.update({
      where: { id: first.runId },
      data: { status: 'extracted', finishedAt: new Date() },
    });
    const second = await addVersion(db, first.documentId, file('v2'));
    expect(second?.supersededRunIds).toEqual([]);
    await expect(
      db.extractionRun.findUniqueOrThrow({ where: { id: first.runId } }),
    ).resolves.toMatchObject({
      status: 'extracted',
    });
  });

  it('gives concurrent uploads dense, unique numbers and leaves exactly one active run', async () => {
    const first = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('v1'),
      trigger: 'upload',
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        addVersion(db, first.documentId, file(`c${String(index)}`)),
      ),
    );
    const numbers = results
      .map((result) => result?.versionNumber)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(numbers).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);

    const runs = await db.extractionRun.findMany({
      include: { version: { select: { number: true } } },
    });
    const active = runs.filter((run) => run.status === 'queued' || run.status === 'extracting');
    expect(active).toHaveLength(1);
    expect(active[0]?.version.number).toBe(9);
    expect(runs.filter((run) => run.status === 'superseded')).toHaveLength(8);
    await expect(
      db.document.findUniqueOrThrow({ where: { id: first.documentId } }),
    ).resolves.toMatchObject({
      latestVersionNumber: 9,
    });
  });
});

describe('queries', () => {
  it('lists documents newest first with their current version, run status and progress', async () => {
    const lease = await createDocument(db, {
      type: 'lease',
      title: 'Lease',
      file: file('l'),
      trigger: 'seed',
    });
    const invoice = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('i1'),
      trigger: 'upload',
    });
    await addVersion(db, invoice.documentId, file('i2'));

    const list = await listDocuments(db);
    expect(
      list.map((item) => [item.title, item.currentVersion.number, item.currentVersion.run?.status]),
    ).toEqual([
      ['Invoice', 2, 'queued'],
      ['Lease', 1, 'queued'],
    ]);
    expect(list[0]?.progress).toEqual({
      pending: 0,
      approved: 0,
      corrected: 0,
      carriedOver: 0,
      total: 0,
    });
    expect(list[1]?.id).toBe(lease.documentId);
  });

  it('reads a document with its version history and the current version in detail', async () => {
    const invoice = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('i1'),
      trigger: 'upload',
    });
    await addVersion(db, invoice.documentId, file('i2'));
    const detail = await getDocument(db, invoice.documentId);
    expect(detail?.versions.map((version) => [version.number, version.run?.status])).toEqual([
      [2, 'queued'],
      [1, 'superseded'],
    ]);
    expect(detail?.currentVersion).toMatchObject({ number: 2, values: [], parsedText: null });
    await expect(getDocument(db, '0193a000-0000-7000-8000-000000000000')).resolves.toBeNull();
  });

  it('reads any version by number, and values with their latest review and previous value', async () => {
    const invoice = await createDocument(db, {
      type: 'invoice',
      title: 'Invoice',
      file: file('i1'),
      trigger: 'upload',
    });
    const v1Value = await db.extractedValue.create({
      data: {
        versionId: invoice.versionId,
        runId: invoice.runId,
        fieldKey: 'invoice_number',
        fieldType: 'string',
        comparison: 'new',
        value: 'INV-1',
        raw: 'INV-1',
        quote: 'Invoice Number: INV-1',
        quoteStart: 0,
        quoteEnd: 21,
        quoteOccurrences: 1,
      },
    });
    const approval = await db.review.create({
      data: { valueId: v1Value.id, action: 'approve', origin: 'reviewer', basedOnSequence: 0n },
    });
    await db.review.create({
      data: {
        valueId: v1Value.id,
        action: 'correct',
        origin: 'reviewer',
        correctedValue: 'INV-2',
        note: 'typo',
        basedOnSequence: approval.sequence,
      },
    });
    const second = await addVersion(db, invoice.documentId, file('i2'));
    await db.extractedValue.create({
      data: {
        versionId: second?.versionId ?? '',
        runId: second?.runId ?? '',
        fieldKey: 'invoice_number',
        fieldType: 'string',
        comparison: 'changed',
        gapReason: 'not_found',
        previousValueId: v1Value.id,
      },
    });

    const v1 = await getVersion(db, invoice.documentId, 1);
    expect(v1?.values).toEqual([
      expect.objectContaining({
        fieldKey: 'invoice_number',
        latestReview: expect.objectContaining({ action: 'correct', note: 'typo' }) as unknown,
      }),
    ]);
    const v2 = await getVersion(db, invoice.documentId, 2);
    expect(v2?.values[0]?.previousValue).toMatchObject({
      versionNumber: 1,
      value: 'INV-1',
      latestReview: { action: 'correct', correctedValue: 'INV-2' },
    });
    await expect(getVersion(db, invoice.documentId, 3)).resolves.toBeNull();
  });
});
