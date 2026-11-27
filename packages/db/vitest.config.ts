import { configDefaults, defineConfig } from 'vitest/config';

// Unit tests only. Integration tests (*.int.test.ts) need Postgres: vitest.integration.config.ts.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'src/**/*.int.test.ts'],
  },
});
