import nextVitals from 'eslint-config-next/core-web-vitals';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

import { javascriptFiles, sharedRules, typeAware } from './shared.js';

/**
 * ESLint flat config for the Next.js app: Next's core-web-vitals rules plus the same
 * type-aware strict TypeScript rules as the Node packages.
 * @param {{ tsconfigRootDir: string }} options
 */
export function nextConfig({ tsconfigRootDir }) {
  return defineConfig([
    globalIgnores(['.next/**', 'out/**', 'coverage/**', 'next-env.d.ts']),
    ...nextVitals,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    typeAware(tsconfigRootDir),
    { rules: sharedRules },
    javascriptFiles,
    prettier,
  ]);
}
