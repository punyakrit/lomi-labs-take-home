import { readFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';

import { DOCUMENT_TYPES } from '@lomi/core';
import { z } from 'zod';

import type { PrismaClient } from './client.ts';
import { createDocument } from './documents.ts';
import { Prisma } from './generated/prisma/client.ts';

const manifestSchema = z.array(
  z.object({
    id: z.string().min(1),
    type: z.enum(DOCUMENT_TYPES),
    title: z.string().min(1),
    versions: z
      .array(
        z.object({
          version: z.int().positive(),
          file: z.string().min(1),
          note: z.string().optional(),
        }),
      )
      .min(1),
  }),
);

export interface SeedResult {
  /** Fixture ids created by this run. */
  readonly created: string[];
  /** Fixture ids that already existed. */
  readonly skipped: string[];
}

/**
 * Seeds version 1 of each document in `<fixturesDir>/documents.json` through the same write path
 * as uploads (document, version, file and a queued run in one transaction). Writes to Postgres
 * only: the worker's reconciler enqueues the runs (ADR 0004). Idempotent, including when two
 * seeds race: the unique external_ref decides.
 */
export async function seedFixtures(db: PrismaClient, fixturesDir: string): Promise<SeedResult> {
  const root = resolve(fixturesDir);
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(join(root, 'documents.json'), 'utf8')) as unknown,
  );
  const result: SeedResult = { created: [], skipped: [] };

  for (const fixture of manifest) {
    const first = fixture.versions.find((version) => version.version === 1);
    if (first === undefined) throw new Error(`Fixture ${fixture.id} has no version 1`);

    const existing = await db.document.findUnique({
      where: { externalRef: fixture.id },
      select: { id: true },
    });
    if (existing !== null) {
      result.skipped.push(fixture.id);
      continue;
    }

    const path = resolve(root, first.file);
    if (relative(root, path).startsWith('..')) {
      throw new Error(`Fixture file ${first.file} is outside ${root}`);
    }
    const bytes = new Uint8Array(await readFile(path));
    try {
      await createDocument(db, {
        type: fixture.type,
        title: fixture.title,
        externalRef: fixture.id,
        file: { fileName: basename(path), bytes },
        trigger: 'seed',
      });
      result.created.push(fixture.id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        result.skipped.push(fixture.id);
        continue;
      }
      throw error;
    }
  }
  return result;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
