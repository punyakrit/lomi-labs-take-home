import { prepareTestDatabase, testDatabaseUrl } from '@lomi/db/testing';

/** Recreates and migrates the worker's test database once per run. */
export default async function setup(): Promise<void> {
  await prepareTestDatabase(testDatabaseUrl('worker'));
}
