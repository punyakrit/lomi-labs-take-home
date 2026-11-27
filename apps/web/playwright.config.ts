import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running Compose stack with the fake LLM (never the real model).
 * Locally: `pnpm e2e` starts a separate stack, runs these and tears it down. In CI the stack
 * job runs them against the stack it already started. The tests change data (reviews, a new
 * version), so they run once, in order, without retries, against a freshly seeded stack.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
    },
  ],
});
