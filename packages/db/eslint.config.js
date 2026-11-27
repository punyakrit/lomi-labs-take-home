import { restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

const config = [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: [
      '@lomi/contracts',
      'fastify',
      '@fastify/*',
      'bullmq',
      'ioredis',
      'next',
      'next/*',
      'react',
    ],
    message: 'packages/db is data access only: no HTTP, queue or UI code (ADR 0001).',
  }),
];

export default config;
