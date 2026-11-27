import { restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

const config = [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['next', 'next/*', 'react', 'react-dom', 'unpdf', '@anthropic-ai/*'],
    message: 'apps/api serves HTTP; parsing and LLM calls belong to the worker (ADR 0010).',
  }),
];

export default config;
