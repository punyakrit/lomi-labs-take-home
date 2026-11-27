import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Component tests opt into jsdom with a `@vitest-environment jsdom` comment.
    include: ['{app,src}/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
  },
});
