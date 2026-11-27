import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from './generated/prisma/client.ts';

/**
 * Creates a Prisma client over node-postgres (Prisma 7 requires a driver adapter).
 * Connections open lazily on the first query; call `$disconnect()` on shutdown.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export type { PrismaClient };
