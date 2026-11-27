import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { createPrismaClient, type PrismaClient } from './client.ts';

/**
 * Helpers for integration tests in this and other packages. Each package uses its own database
 * (`<TEST_DATABASE_URL>_<suffix>`) so Turborepo can run their integration tests in parallel.
 */

const DEFAULT_TEST_DATABASE_URL = 'postgresql://lomi:lomi@localhost:55432/lomi_test';
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);

export function testDatabaseUrl(suffix: string): string {
  const url = new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL);
  url.pathname = `${url.pathname}_${suffix}`;
  return url.toString();
}

/**
 * Recreates the test database from scratch and applies every migration, so each integration run
 * starts from the real migration history. Refuses any database whose name is not a test name.
 */
export async function prepareTestDatabase(databaseUrl: string): Promise<void> {
  const target = new URL(databaseUrl);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[a-z0-9_]*_test_[a-z0-9_]+$/u.test(name)) {
    throw new Error(`Refusing to recreate "${name}": not a test database name (expected *_test_*)`);
  }

  const maintenance = new URL(databaseUrl);
  maintenance.pathname = '/postgres';
  const admin = createPrismaClient(maintenance.toString());
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }

  await run(join(packageRoot, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy'], {
    cwd: packageRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}

/** Empties every table. TRUNCATE does not fire the append-only row triggers. */
export async function truncateAll(client: PrismaClient): Promise<void> {
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE review, extracted_value, extraction_attempt, extraction_run, version_file, document_version, document RESTART IDENTITY CASCADE',
  );
}
