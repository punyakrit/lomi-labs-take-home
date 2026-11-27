import { configDefaults, defineConfig } from 'vitest/config';

// Unit tests only. Integration tests (*.int.test.ts) need Postgres and Redis.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'src/**/*.int.test.ts'],
  },
});
