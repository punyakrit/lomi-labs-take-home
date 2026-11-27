/**
 * End-to-end UI tests against the real stack with the fake LLM.
 *
 *   node scripts/e2e/run.ts                 # build, start, run Playwright, tear down
 *   node scripts/e2e/run.ts --screenshots   # also write docs/screenshots/*.png
 *   node scripts/e2e/run.ts --keep          # leave the stack running afterwards
 *
 * Runs as its own Compose project (`lomi-e2e`) on its own ports, so a development stack is never
 * touched, and every run starts from a freshly seeded database. CI runs the same Playwright tests
 * against the stack its smoke-test job starts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = new URL('../../', import.meta.url);
const project = 'lomi-e2e';
const ports = { web: 4200, api: 4201, postgres: 45532, redis: 46479 };
const keep = process.argv.includes('--keep');
const screenshots = process.argv.includes('--screenshots');

const env = {
  ...process.env,
  WEB_HOST_PORT: String(ports.web),
  API_HOST_PORT: String(ports.api),
  POSTGRES_HOST_PORT: String(ports.postgres),
  REDIS_HOST_PORT: String(ports.redis),
  FAKE_LLM_LATENCY_MS: '1500',
};

function compose(...args: string[]): void {
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      project,
      '-f',
      'docker-compose.yml',
      '-f',
      'docker-compose.fake-llm.yml',
      ...args,
    ],
    { cwd: repo, env, stdio: 'inherit' },
  );
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error(`${url} did not become ready`);
}

let exitCode = 1;
try {
  compose('down', '--volumes', '--remove-orphans');
  compose('up', '--build', '--detach', '--wait', '--wait-timeout', '600');
  await waitFor(`http://127.0.0.1:${String(ports.web)}/healthz`, 60_000);
  const result = spawnSync('pnpm', ['--filter', '@lomi/web', 'exec', 'playwright', 'test'], {
    cwd: repo,
    stdio: 'inherit',
    env: {
      ...process.env,
      E2E_BASE_URL: `http://localhost:${String(ports.web)}`,
      ...(screenshots ? { SAVE_SCREENSHOTS: '1' } : {}),
    },
  });
  exitCode = result.status ?? 1;
} catch (error) {
  process.stdout.write(`e2e run aborted: ${(error as Error).message}\n`);
} finally {
  if (!keep) compose('down', '--volumes', '--remove-orphans');
}
process.exitCode = exitCode;
