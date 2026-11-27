import { restrictImports } from '@lomi/eslint-config/boundaries';
import { nextConfig } from '@lomi/eslint-config/next';

const config = [
  ...nextConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['@lomi/core', '@lomi/db', '@prisma/*', 'bullmq', 'ioredis', 'fastify', 'pino'],
    message: 'apps/web talks to the API only; it may import @lomi/contracts (ADR 0001, ADR 0014).',
  }),
];

export default config;
