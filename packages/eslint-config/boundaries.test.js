import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import { ioModules, restrictImports } from './boundaries.js';

function lint(code, filePath) {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      // Real package configs always include objects matching .ts files (typescript-eslint).
      { files: ['**/*.ts'] },
      restrictImports({ forbidden: ioModules, message: 'pure package' }),
    ],
  });
  return eslint.lintText(code, { filePath });
}

describe('restrictImports', () => {
  it('rejects a forbidden import in source files', async () => {
    const [result] = await lint("import { readFile } from 'node:fs/promises';\n", 'src/a.ts');
    expect(result.messages.map((message) => message.ruleId)).toEqual(['no-restricted-imports']);
  });

  it('allows imports that are not forbidden', async () => {
    const [result] = await lint("import { z } from 'zod';\n", 'src/a.ts');
    expect(result.messages).toEqual([]);
  });

  it('does not apply to test files, which may read fixtures', async () => {
    const [result] = await lint("import { readFile } from 'node:fs/promises';\n", 'src/a.test.ts');
    expect(result.messages).toEqual([]);
  });
});
