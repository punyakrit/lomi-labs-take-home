import tseslint from 'typescript-eslint';

/** Rules shared by every TypeScript package, on top of typescript-eslint strict-type-checked. */
export const sharedRules = {
  '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
  '@typescript-eslint/no-import-type-side-effects': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
  '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
  '@typescript-eslint/no-unused-vars': [
    'error',
    {
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
      caughtErrorsIgnorePattern: '^_',
      ignoreRestSiblings: true,
    },
  ],
  'no-console': 'error',
  eqeqeq: ['error', 'always'],
};

/** Type-aware parser options; `tsconfigRootDir` must be the consuming package's directory. */
export const typeAware = (tsconfigRootDir) => ({
  languageOptions: {
    parserOptions: { projectService: true, tsconfigRootDir },
  },
});

/**
 * Tool configuration files outside `src` (eslint.config.js, prisma.config.ts, vitest.*.ts)
 * are not part of any tsconfig, so they are linted without type information.
 */
export const javascriptFiles = {
  files: ['**/*.{js,mjs,cjs}', '*.config.ts', 'vitest.*.ts'],
  extends: [tseslint.configs.disableTypeChecked],
};
