import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { validateExtraction, type ModelCallRecord, type ModelFieldOutput } from '@lomi/core';

import { createPrismaClient, type PrismaClient } from './client.ts';
import { claimRun, commitExtraction, recordParsedText, type CommitResult } from './runs.ts';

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
    'TRUNCATE TABLE llm_usage_day, review, extracted_value, extraction_attempt, extraction_run, version_file, document_version, document RESTART IDENTITY CASCADE',
  );
}

const TEST_CALL: ModelCallRecord = {
  model: 'test',
  prompt: { version: 'test' },
  rawResponse: { test: true },
  stopReason: 'end_turn',
  requestId: null,
  inputTokens: 0,
  outputTokens: 0,
  usage: null,
  latencyMs: 0,
};

/**
 * Runs a queued run through the worker's database path without a worker: claim, record the
 * parsed text, validate the given model outputs against it and commit (carry-over included).
 */
export async function extractForTest(
  db: PrismaClient,
  runId: string,
  input: { text: string; outputs: Readonly<Record<string, ModelFieldOutput>> },
): Promise<CommitResult> {
  const claim = await claimRun(db, runId, { workerId: 'test-worker', leaseMs: 60_000 });
  if (claim.kind !== 'claimed') throw new Error(`Run ${runId} could not be claimed: ${claim.kind}`);
  const text = await recordParsedText(db, claim.versionId, {
    text: input.text,
    parser: 'test',
    pageCount: 1,
  });
  return commitExtraction(db, {
    runId,
    attemptId: claim.attemptId,
    versionId: claim.versionId,
    values: validateExtraction(claim.documentType, input.outputs, text),
    call: TEST_CALL,
  });
}
