import { restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

export default [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['next', 'next/*', 'react', 'react-dom', 'unpdf', '@anthropic-ai/*'],
    message: 'apps/api serves HTTP; parsing and LLM calls belong to the worker (ADR 0010).',
  }),
];
