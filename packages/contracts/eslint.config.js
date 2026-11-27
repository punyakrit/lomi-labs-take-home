import { ioModules, restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

const config = [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['@lomi/db', '@lomi/contracts', ...ioModules],
    message: 'packages/contracts holds schemas only: it may import zod and @lomi/core (ADR 0001).',
  }),
];

export default config;
