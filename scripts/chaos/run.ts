/**
 * Chaos check against the real stack (Docker Compose, fake LLM with latency).
 *
 *   node scripts/chaos/run.ts            # build, run every scenario, tear down
 *   node scripts/chaos/run.ts --keep     # leave the stack running afterwards
 *
 * Runs as its own Compose project (`lomi-chaos`) on its own ports, so it never touches a
 * development stack. Each scenario uploads a document, disrupts the system while the run is in
 * flight, and asserts through the API that the document ends `extracted`, or `failed` and
 * retryable. A document still queued or extracting after the deadline is reported as stuck.
 * The version scenarios upload revisions while a run is extracting and check that exactly one
 * version ends extracted, older active runs are superseded, and carry-over used the right baseline.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import { buildPdf } from '../../apps/worker/src/testing/pdf.ts';

const repo = new URL('../../', import.meta.url);
const project = 'lomi-chaos';
const ports = { api: 4101, web: 4100, postgres: 45432, redis: 46379 };
const api = `http://127.0.0.1:${String(ports.api)}`;
const SETTLE_TIMEOUT_MS = 120_000;
const keep = process.argv.includes('--keep');

const composeEnv = {
  ...process.env,
  API_HOST_PORT: String(ports.api),
  WEB_HOST_PORT: String(ports.web),
  POSTGRES_HOST_PORT: String(ports.postgres),
  REDIS_HOST_PORT: String(ports.redis),
  FAKE_LLM_LATENCY_MS: '4000',
};

function compose(...args: string[]): string {
  return execFileSync(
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
    { cwd: repo, env: composeEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

const log = (message: string) => {
  process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${message}\n`);
};

interface Run {
  status: string;
  retryable: boolean;
  failure: { code: string } | null;
  attempts: { made: number };
  attemptLog: { outcome: string | null }[];
}
interface ValueView {
  id: string;
  field: string;
  status: string;
  comparison: string;
  review: { state: string; current: { sequence: number } | null };
  previous: { versionNumber: number } | null;
}
interface Detail {
  id: string;
  status: string;
  currentVersion: { number: number; run: Run | null; values: ValueView[] };
  versions: { number: number; run: Run | null }[];
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${api}${path}`);
  if (!response.ok) throw new Error(`GET ${path}: ${String(response.status)}`);
  return (await response.json()) as T;
}

async function uploadVersion(
  id: string,
  bytes: Uint8Array<ArrayBuffer>,
  name: string,
): Promise<Detail> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), `${name}.pdf`);
  const response = await fetch(`${api}/documents/${id}/versions`, { method: 'POST', body: form });
  if (response.status !== 201)
    throw new Error(`new version ${name}: ${String(response.status)} ${await response.text()}`);
  return (await response.json()) as Detail;
}

async function approve(value: ValueView): Promise<void> {
  const response = await fetch(`${api}/values/${value.id}/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'approve',
      expectedSequence: value.review.current?.sequence ?? null,
    }),
  });
  if (response.status !== 201)
    throw new Error(`approve ${value.field}: ${String(response.status)}`);
}

async function upload(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Detail> {
  const form = new FormData();
  form.append('type', 'invoice');
  form.append('title', `chaos: ${name}`);
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), `${name}.pdf`);
  const response = await fetch(`${api}/documents`, { method: 'POST', body: form });
  if (response.status !== 201)
    throw new Error(`upload ${name}: ${String(response.status)} ${await response.text()}`);
  return (await response.json()) as Detail;
}

/** Polls the document until its status satisfies `done` (this is what the UI does). */
async function waitFor(
  id: string,
  done: (detail: Detail) => boolean,
  timeoutMs: number,
): Promise<Detail> {
  const deadline = Date.now() + timeoutMs;
  let detail = await getJson<Detail>(`/documents/${id}`);
  while (!done(detail) && Date.now() < deadline) {
    await sleep(500);
    detail = await getJson<Detail>(`/documents/${id}`).catch(() => detail);
  }
  return detail;
}

const settled = (detail: Detail) => detail.status === 'extracted' || detail.status === 'failed';

async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${api}/readyz`)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error('API did not become ready');
}

interface Outcome {
  scenario: string;
  final: string;
  run: string;
  values: number;
  attempts: string;
  pass: boolean;
  note: string;
}

function judge(scenario: string, detail: Detail, note: string): Outcome {
  const run = detail.currentVersion.run;
  const ok =
    (detail.status === 'extracted' && detail.currentVersion.values.length === 5) ||
    (detail.status === 'failed' && run?.retryable === true);
  return {
    scenario,
    final: detail.status,
    run: run === null ? 'none' : `${run.status}${run.failure ? ` (${run.failure.code})` : ''}`,
    values: detail.currentVersion.values.length,
    attempts: run?.attemptLog.map((attempt) => attempt.outcome ?? 'in progress').join(' > ') ?? '',
    pass: ok,
    note: ok ? note : `STUCK OR WRONG: ${note}`,
  };
}

const invoice = new Uint8Array(readFileSync(new URL('fixtures/documents/invoice-001.pdf', repo)));
const invoiceV2 = new Uint8Array(
  readFileSync(new URL('fixtures/documents/invoice-001.v2.pdf', repo)),
);

/**
 * Final state after revisions: the current version is the newest, its run extracted with five
 * values; every older version's run is extracted (if it finished first) or superseded; exactly
 * one active-or-extracted run per version, and nothing still queued or extracting.
 */
function versionsSettledCorrectly(detail: Detail, expectedCurrent: number): string | null {
  if (detail.currentVersion.number !== expectedCurrent) {
    return `current version is ${String(detail.currentVersion.number)}, expected ${String(expectedCurrent)}`;
  }
  if (detail.status !== 'extracted' || detail.currentVersion.values.length !== 5) {
    return `current version is ${detail.status} with ${String(detail.currentVersion.values.length)} values`;
  }
  const stuck = detail.versions.filter(
    (version) => version.run?.status === 'queued' || version.run?.status === 'extracting',
  );
  if (stuck.length > 0) return `versions still active: ${stuck.map((v) => v.number).join(', ')}`;
  return null;
}

const runStatuses = (detail: Detail) =>
  detail.versions
    .map((version) => `v${String(version.number)} ${version.run?.status ?? 'none'}`)
    .join(', ');

async function scenario(name: string, act: (id: string) => Promise<string>): Promise<Outcome> {
  log(`scenario: ${name}`);
  const document = await upload(invoice, name.replaceAll(' ', '-'));
  const inFlight = await waitFor(document.id, (detail) => detail.status === 'extracting', 30_000);
  log(`  ${document.id} is ${inFlight.status}; disrupting`);
  const note = await act(document.id);
  await waitForApi();
  const final = await waitFor(document.id, settled, SETTLE_TIMEOUT_MS);
  const outcome = judge(name, final, note);
  log(`  -> ${outcome.final}, ${String(outcome.values)} values, attempts: ${outcome.attempts}`);
  return outcome;
}

async function main(): Promise<void> {
  log('building and starting the stack with the fake LLM (4 s latency)');
  compose('down', '--volumes', '--remove-orphans');
  compose('up', '--build', '--detach', '--wait', '--wait-timeout', '600');
  await waitForApi();

  const seeded = await getJson<{ documents: { id: string; status: string }[] }>('/documents');
  log(`seeded documents: ${String(seeded.documents.length)}; waiting for them to settle`);
  for (const document of seeded.documents) await waitFor(document.id, settled, SETTLE_TIMEOUT_MS);

  const outcomes: Outcome[] = [];

  outcomes.push(
    await scenario('compose restart', async () => {
      compose('restart');
      return 'every service restarted while the run was extracting';
    }),
  );

  outcomes.push(
    await scenario('kill worker', async () => {
      compose('kill', '--signal', 'SIGKILL', 'worker');
      compose('up', '--detach', '--wait', 'worker');
      return 'worker SIGKILLed mid-run, then started again';
    }),
  );

  outcomes.push(
    await scenario('flushall and restart', async () => {
      compose('exec', '-T', 'redis', 'redis-cli', 'FLUSHALL');
      compose('restart');
      return 'Redis FLUSHALL while extracting, then every service restarted';
    }),
  );

  log('scenario: redis down at upload');
  compose('stop', 'redis');
  const whileDown = await upload(invoice, 'redis-down');
  compose('start', 'redis');
  const recovered = await waitFor(whileDown.id, settled, SETTLE_TIMEOUT_MS);
  outcomes.push(
    judge('redis down at upload', recovered, 'uploaded with Redis stopped, then Redis started'),
  );

  log('scenario: double retry');
  const failing = await upload(
    buildPdf(['INVOICE', 'Invoice Number: CHAOS-1', 'FAKE-LLM:FAIL-ONCE:llm_auth']),
    'double-retry',
  );
  const failed = await waitFor(failing.id, settled, SETTLE_TIMEOUT_MS);
  log(
    `  first run ended ${failed.status} (${failed.currentVersion.run?.failure?.code ?? '-'}), retryable: ${String(failed.currentVersion.run?.retryable)}`,
  );
  const retries = await Promise.all([
    fetch(`${api}/documents/${failing.id}/retry`, { method: 'POST' }),
    fetch(`${api}/documents/${failing.id}/retry`, { method: 'POST' }),
  ]);
  const codes = retries.map((response) => response.status).sort();
  const afterRetry = await waitFor(failing.id, settled, SETTLE_TIMEOUT_MS);
  const retryOutcome = judge(
    'double retry',
    afterRetry,
    `two concurrent retries answered ${codes.join(' and ')}`,
  );
  outcomes.push({
    ...retryOutcome,
    pass: retryOutcome.pass && codes.join(',') === '202,409' && afterRetry.status === 'extracted',
  });

  log('scenario: new version while extracting');
  {
    const document = await upload(invoice, 'new-version-while-extracting');
    await waitFor(document.id, (detail) => detail.status === 'extracting', 30_000);
    await uploadVersion(document.id, invoiceV2, 'invoice-001.v2');
    const final = await waitFor(
      document.id,
      (detail) => detail.currentVersion.number === 2 && settled(detail),
      SETTLE_TIMEOUT_MS,
    );
    const problem =
      versionsSettledCorrectly(final, 2) ??
      (final.versions.find((version) => version.number === 1)?.run?.status === 'superseded'
        ? null
        : 'v1 was not superseded') ??
      (final.currentVersion.values.every((value) => value.comparison === 'new')
        ? null
        : 'v2 compared against a baseline although v1 never finished');
    outcomes.push({
      ...judge('new version while extracting', final, ''),
      run: runStatuses(final),
      pass: problem === null,
      note: problem ?? 'v1 superseded mid-run; v2 extracted with no baseline',
    });
  }

  log('scenario: two revisions while extracting, worker killed');
  {
    const document = await upload(invoice, 'revisions-and-kill');
    const extracted = await waitFor(document.id, settled, SETTLE_TIMEOUT_MS);
    for (const value of extracted.currentVersion.values.slice(0, 3)) await approve(value);
    await uploadVersion(document.id, invoiceV2, 'invoice-001.v2');
    await waitFor(document.id, (detail) => detail.status === 'extracting', 30_000);
    await uploadVersion(document.id, invoiceV2, 'invoice-001.v3');
    compose('kill', '--signal', 'SIGKILL', 'worker');
    compose('up', '--detach', '--wait', 'worker');
    const final = await waitFor(
      document.id,
      (detail) => detail.currentVersion.number === 3 && settled(detail),
      SETTLE_TIMEOUT_MS,
    );
    const values = final.currentVersion.values;
    const states = values.map((value) => `${value.field}:${value.review.state}`);
    const expected = [
      'invoice_number:carried_over',
      'issue_date:carried_over',
      'due_date:pending',
      'vendor_name:pending',
      'total_amount:pending',
    ];
    const problem =
      versionsSettledCorrectly(final, 3) ??
      (final.versions.find((version) => version.number === 2)?.run?.status === 'superseded'
        ? null
        : 'v2 was not superseded') ??
      (values.every((value) => value.previous?.versionNumber === 1)
        ? null
        : 'v3 did not use v1 as its baseline') ??
      (states.join(',') === expected.join(',') ? null : `review states ${states.join(', ')}`);
    outcomes.push({
      ...judge('two revisions while extracting, worker killed', final, ''),
      run: runStatuses(final),
      pass: problem === null,
      note:
        problem ??
        'v2 superseded mid-run and its worker SIGKILLed; v3 carried 2 of 3 approvals from v1 (due_date changed)',
    });
  }

  process.stdout.write(
    '\n| Scenario | Final status | Current run | Values | Attempts | Result |\n|---|---|---|---|---|---|\n',
  );
  for (const outcome of outcomes) {
    process.stdout.write(
      `| ${outcome.scenario} | ${outcome.final} | ${outcome.run} | ${String(outcome.values)} | ${outcome.attempts} | ${outcome.pass ? 'pass' : 'FAIL'}: ${outcome.note} |\n`,
    );
  }
  const failures = outcomes.filter((outcome) => !outcome.pass).length;
  process.stdout.write(
    `\n${String(outcomes.length - failures)}/${String(outcomes.length)} scenarios passed\n`,
  );
  if (failures > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  process.stdout.write(`chaos run aborted: ${(error as Error).message}\n`);
  process.exitCode = 1;
} finally {
  if (!keep) {
    log('tearing down the chaos stack');
    compose('down', '--volumes', '--remove-orphans');
  }
}
