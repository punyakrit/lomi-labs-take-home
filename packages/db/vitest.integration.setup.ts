import { prepareTestDatabase, testDatabaseUrl } from './src/testing.ts';

/** Creates and migrates this package's test database once per run. */
export default async function setup(): Promise<void> {
  await prepareTestDatabase(testDatabaseUrl('db'));
}
