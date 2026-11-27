import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { seedFixtures } from './seed-fixtures.ts';
import { testDatabaseUrl, truncateAll } from './testing.ts';

const db = createPrismaClient(testDatabaseUrl('db'));
const fixturesDir = fileURLToPath(new URL('../../../fixtures/', import.meta.url));

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('seedFixtures', () => {
  it('writes version 1 of each fixture with a queued seed run', async () => {
    const result = await seedFixtures(db, fixturesDir);
    expect(result.created.sort()).toEqual(['doc-invoice-001', 'doc-lease-001', 'doc-report-001']);
    expect(result.skipped).toEqual([]);

    const documents = await db.document.findMany({
      orderBy: { externalRef: 'asc' },
      include: { versions: { include: { runs: true, file: true } } },
    });
    expect(
      documents.map((document) => [document.externalRef, document.type, document.versions.length]),
    ).toEqual([
      ['doc-invoice-001', 'invoice', 1],
      ['doc-lease-001', 'lease', 1],
      ['doc-report-001', 'market_report', 1],
    ]);
    for (const document of documents) {
      const [version] = document.versions;
      expect(version?.number).toBe(1);
      expect(version?.runs.map((run) => [run.status, run.trigger])).toEqual([['queued', 'seed']]);
    }

    const invoice = documents[0]?.versions[0];
    const bytes = await readFile(new URL('documents/invoice-001.pdf', `file://${fixturesDir}`));
    expect(invoice?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(invoice?.fileName).toBe('invoice-001.pdf');
  });

  it('is idempotent: a second run creates nothing', async () => {
    await seedFixtures(db, fixturesDir);
    const second = await seedFixtures(db, fixturesDir);
    expect(second.created).toEqual([]);
    expect(second.skipped.sort()).toEqual(['doc-invoice-001', 'doc-lease-001', 'doc-report-001']);
    expect(await db.document.count()).toBe(3);
    expect(await db.documentVersion.count()).toBe(3);
    expect(await db.extractionRun.count()).toBe(3);
  });

  it('stays idempotent when two seeds run at the same time', async () => {
    await Promise.all([seedFixtures(db, fixturesDir), seedFixtures(db, fixturesDir)]);
    expect(await db.document.count()).toBe(3);
    expect(await db.extractionRun.count()).toBe(3);
  });
});
