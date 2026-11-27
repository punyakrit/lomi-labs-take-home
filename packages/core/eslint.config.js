import { ioModules, restrictImports } from '@lomi/eslint-config/boundaries';
import { nodeConfig } from '@lomi/eslint-config/node';

const config = [
  ...nodeConfig({ tsconfigRootDir: import.meta.dirname }),
  restrictImports({
    forbidden: ['@lomi/*', ...ioModules],
    message:
      'packages/core is pure domain logic: no I/O, no frameworks, no workspace imports (ADR 0001).',
  }),
];

export default config;
