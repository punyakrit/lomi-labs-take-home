import { restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

export default [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['next', 'next/*', 'react', 'react-dom', 'fastify', '@fastify/*'],
    message: 'apps/worker runs jobs; HTTP routes belong to apps/api (ADR 0001).',
  }),
];
