import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { createDocument } from './documents.ts';
import { testDatabaseUrl, truncateAll } from './testing.ts';

const db = createPrismaClient(testDatabaseUrl('db'));
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.7 ${label}`);
const packageRoot = fileURLToPath(new URL('..', import.meta.url));

/** The database's own message: Prisma keeps it in meta.driverAdapterError, not in .message. */
async function rejectionText(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const { message, meta } = error as { message: string; meta?: unknown };
    return `${message} ${JSON.stringify(meta ?? null)}`;
  }
  throw new Error('expected the statement to be rejected');
}

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function newVersion() {
  return createDocument(db, {
    type: 'invoice',
    title: 'Schema test',
    file: { fileName: 'a.pdf', bytes: pdf('a') },
    trigger: 'upload',
  });
}

describe('migrations', () => {
  it('produce exactly the schema in schema.prisma (no drift)', async () => {
    const run = promisify(execFile);
    const outcome = await run(
      'node_modules/.bin/prisma',
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      { cwd: packageRoot, env: { ...process.env, DATABASE_URL: testDatabaseUrl('db') } },
    ).then(
      () => 0,
      (error: unknown) => (error as { code?: number }).code ?? -1,
    );
    expect(outcome).toBe(0);
  });
});

describe('partial unique indexes on extraction_run (ADR 0005)', () => {
  it('exist with the expected predicates', async () => {
    const rows = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'extraction_run' AND indexdef LIKE '%WHERE%' ORDER BY indexname`;
    expect(rows).toEqual([
      {
        indexname: 'extraction_run_one_active_per_version',
        indexdef: expect.stringMatching(
          /UNIQUE INDEX .* \(version_id\) WHERE \(status = ANY \(ARRAY\['queued'::run_status, 'extracting'::run_status\]\)\)$/u,
        ) as unknown,
      },
      {
        indexname: 'extraction_run_one_extracted_per_version',
        indexdef: expect.stringMatching(
          /UNIQUE INDEX .* \(version_id\) WHERE \(status = 'extracted'::run_status\)$/u,
        ) as unknown,
      },
    ]);
  });

  it('reject a second active run for the same version', async () => {
    const { versionId } = await newVersion();
    await expect(
      db.extractionRun.create({ data: { versionId, trigger: 'retry' } }),
    ).rejects.toThrow(/extraction_run_one_active_per_version|Unique constraint/u);
  });

  it('reject a second extracted run for the same version', async () => {
    const { versionId, runId } = await newVersion();
    const finishedAt = new Date();
    await db.extractionRun.update({
      where: { id: runId },
      data: { status: 'extracted', finishedAt },
    });
    await expect(
      db.extractionRun.create({
        data: { versionId, trigger: 'retry', status: 'extracted', finishedAt },
      }),
    ).rejects.toThrow(/extraction_run_one_extracted_per_version|Unique constraint/u);
  });

  it('allow a new active run once the previous one failed', async () => {
    const { versionId, runId } = await newVersion();
    await db.extractionRun.update({
      where: { id: runId },
      data: { status: 'failed', failureCode: 'llm_error', finishedAt: new Date() },
    });
    await expect(
      db.extractionRun.create({ data: { versionId, trigger: 'retry', retryOfRunId: runId } }),
    ).resolves.toMatchObject({ status: 'queued' });
  });
});

describe('CHECK constraints', () => {
  it('reject a run that is extracting without a lease', async () => {
    const { runId } = await newVersion();
    await expect(
      db.extractionRun.update({ where: { id: runId }, data: { status: 'extracting' } }),
    ).rejects.toThrow(/extraction_run_extracting_has_lease_check/u);
  });

  it('reject a failed run without a reason', async () => {
    const { runId } = await newVersion();
    await expect(
      db.extractionRun.update({
        where: { id: runId },
        data: { status: 'failed', finishedAt: new Date() },
      }),
    ).rejects.toThrow(/extraction_run_failed_has_reason_check/u);
  });

  it('reject a value that is both found and a gap, and a found value without evidence', async () => {
    const { versionId, runId } = await newVersion();
    const base = { versionId, runId, fieldType: 'string' as const, comparison: 'new' as const };
    await expect(
      db.extractedValue.create({
        data: {
          ...base,
          fieldKey: 'a',
          value: 'x',
          gapReason: 'not_found',
          raw: 'x',
          quote: 'x',
          quoteStart: 0,
          quoteEnd: 1,
          quoteOccurrences: 1,
        },
      }),
    ).rejects.toThrow(/extracted_value_found_or_gap_check/u);
    await expect(
      db.extractedValue.create({ data: { ...base, fieldKey: 'b', value: 'x' } }),
    ).rejects.toThrow(/extracted_value_found_has_evidence_check/u);
  });

  it('reject a correction without a corrected value', async () => {
    const { versionId, runId } = await newVersion();
    const value = await db.extractedValue.create({
      data: {
        versionId,
        runId,
        fieldKey: 'a',
        fieldType: 'string',
        comparison: 'new',
        gapReason: 'not_found',
      },
    });
    await expect(
      db.review.create({
        data: { valueId: value.id, action: 'correct', origin: 'reviewer', basedOnSequence: 0n },
      }),
    ).rejects.toThrow(/review_correction_has_value_check/u);
  });

  it('reject a review based on a later or negative sequence (ADR 0017)', async () => {
    const { versionId, runId } = await newVersion();
    const value = await db.extractedValue.create({
      data: {
        versionId,
        runId,
        fieldKey: 'a',
        fieldType: 'string',
        comparison: 'new',
        gapReason: 'not_found',
      },
    });
    for (const basedOnSequence of [-1n, 1_000n]) {
      await expect(
        rejectionText(
          db.review.create({
            data: { valueId: value.id, action: 'approve', origin: 'reviewer', basedOnSequence },
          }),
        ),
      ).resolves.toMatch(/review_based_on_earlier_sequence_check/u);
    }
  });
});

describe('optimistic concurrency index on review (ADR 0017)', () => {
  it('rejects two reviews of one value based on the same state', async () => {
    const { versionId, runId } = await newVersion();
    const value = await db.extractedValue.create({
      data: {
        versionId,
        runId,
        fieldKey: 'a',
        fieldType: 'string',
        comparison: 'new',
        gapReason: 'not_found',
      },
    });
    const review = { valueId: value.id, action: 'approve', origin: 'reviewer' } as const;
    await db.review.create({ data: { ...review, basedOnSequence: 0n } });
    await expect(
      rejectionText(db.review.create({ data: { ...review, basedOnSequence: 0n } })),
    ).resolves.toMatch(/P2002|Unique constraint/u);
  });
});

describe('append-only triggers (ADR 0007, ADR 0010)', () => {
  it('forbid updating or deleting extracted values and reviews', async () => {
    const { versionId, runId } = await newVersion();
    const value = await db.extractedValue.create({
      data: {
        versionId,
        runId,
        fieldKey: 'a',
        fieldType: 'string',
        comparison: 'new',
        gapReason: 'not_found',
      },
    });
    const review = await db.review.create({
      data: { valueId: value.id, action: 'approve', origin: 'reviewer', basedOnSequence: 0n },
    });
    await expect(
      rejectionText(
        db.extractedValue.update({ where: { id: value.id }, data: { gapDetail: 'edited' } }),
      ),
    ).resolves.toMatch(/UPDATE on extracted_value is not allowed: rows are append-only/u);
    await expect(rejectionText(db.review.delete({ where: { id: review.id } }))).resolves.toMatch(
      /DELETE on review is not allowed: rows are append-only/u,
    );
  });

  it('allow parsed_text to be written once, then refuse to change it', async () => {
    const { versionId } = await newVersion();
    const write = (text: string) =>
      db.documentVersion.update({
        where: { id: versionId },
        data: { parsedText: text, parser: 'test@1', parsedAt: new Date() },
      });
    await expect(write('first')).resolves.toMatchObject({ parsedText: 'first' });
    await expect(rejectionText(write('second'))).resolves.toMatch(/parsed_text is write-once/u);
  });

  it('forbid changing a version identity or its file', async () => {
    const { versionId } = await newVersion();
    await expect(
      rejectionText(
        db.documentVersion.update({ where: { id: versionId }, data: { sha256: 'tampered' } }),
      ),
    ).resolves.toMatch(/identity columns are immutable/u);
    await expect(
      rejectionText(
        db.versionFile.update({ where: { versionId }, data: { bytes: pdf('tampered') } }),
      ),
    ).resolves.toMatch(/append-only/u);
  });
});
