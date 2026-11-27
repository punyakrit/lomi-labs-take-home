import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import { javascriptFiles, sharedRules, typeAware } from './shared.js';

/**
 * ESLint flat config for Node.js packages (apps/api, apps/worker, packages/*).
 * @param {{ tsconfigRootDir: string }} options
 */
export function nodeConfig({ tsconfigRootDir }) {
  return defineConfig([
    globalIgnores(['dist/**', 'coverage/**', 'src/generated/**']),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    typeAware(tsconfigRootDir),
    { languageOptions: { globals: globals.node }, rules: sharedRules },
    javascriptFiles,
    prettier,
  ]);
}
