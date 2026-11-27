import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';

import { defineConfig } from 'prisma/config';

// Local development only: Prisma 7 does not load .env files itself. In containers the
// environment comes from Compose and the file does not exist. Existing variables win.
const repositoryEnvFile = new URL('../../.env', import.meta.url);
if (process.env.DATABASE_URL === undefined && existsSync(repositoryEnvFile)) {
  loadEnvFile(repositoryEnvFile);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Read directly rather than with env(): `prisma generate` needs no database and must not
  // fail when DATABASE_URL is unset (CI, Docker build stages).
  datasource: { url: process.env.DATABASE_URL },
});
