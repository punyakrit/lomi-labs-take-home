/**
 * Import-boundary rules (ADR 0001). Each package passes the module patterns it must never import.
 * @param {{ forbidden: string[], message: string }} options
 */
export function restrictImports({ forbidden, message }) {
  return {
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: forbidden, message }] }],
    },
  };
}

/** Modules that perform I/O or belong to a runtime framework. */
export const ioModules = [
  'node:*',
  '@prisma/*',
  'bullmq',
  'ioredis',
  'fastify',
  '@fastify/*',
  'next',
  'next/*',
  'react',
  'react-dom',
  '@anthropic-ai/*',
  'unpdf',
  'pino',
];
