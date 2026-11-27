import { fileURLToPath } from 'node:url';

import { pino } from 'pino';
import { z } from 'zod';

import { createPrismaClient } from './client.ts';
import { seedFixtures } from './seed-fixtures.ts';

/**
 * `node dist/seed.js`: seeds version 1 of each fixture. Run by the Compose migrate service after
 * `prisma migrate deploy`. Talks to Postgres only.
 */
const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    FIXTURES_DIR: z.string().min(1).optional(),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .parse(process.env);

const logger = pino({ level: env.LOG_LEVEL, base: { service: 'seed' } });
const fixturesDir =
  env.FIXTURES_DIR ?? fileURLToPath(new URL('../../../fixtures/', import.meta.url));
const db = createPrismaClient(env.DATABASE_URL);

try {
  const result = await seedFixtures(db, fixturesDir);
  logger.info({ fixturesDir, ...result }, 'seed complete');
} catch (error) {
  logger.fatal({ err: error }, 'seed failed');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
