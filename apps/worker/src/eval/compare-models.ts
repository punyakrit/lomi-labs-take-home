/**
 * Opt-in model comparison against the golden file (real API, costs money; not run in CI).
 *
 *   pnpm --filter @lomi/worker eval:models
 *
 * Reads ANTHROPIC_API_KEY from the environment (the script loads the repository .env through
 * Node's --env-file; the key is never printed). Runs every golden entry RUNS times on each model
 * with the production prompt, schema and effort, validates evidence with @lomi/core, and scores
 * against the golden values. Writes per-call results to src/eval/results/ and prints a summary.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { canonicalEquals, ExtractionFailure, validateExtraction } from '@lomi/core';

import { createAnthropicModel } from '../llm/anthropic-model.ts';
import { GOLDEN, type GoldenEntry } from './golden.ts';

const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
type ModelId = (typeof MODELS)[number];
const RUNS = 3;
const EFFORT = 'low' as const;
const BUDGET_USD = 1;

/**
 * USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing, read on
 * 2026-11-27. Haiku 5.5's price applies to prompts up to 100,000 tokens (ours are ~1,500).
 */
const PRICES: Record<ModelId, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
};
const PRICES_CHECKED = '2026-11-27';

const textFiles: Record<string, string> = {
  'invoice-001.v1': 'invoice-001.v1',
  'invoice-001.v2': 'invoice-001.v2',
  'lease-excerpt-001': 'lease-excerpt-001',
  'market-report-excerpt-001': 'market-report-excerpt-001',
};
const textOf = (entry: GoldenEntry) =>
  readFileSync(
    new URL(
      `../../../../packages/core/test-fixtures/${textFiles[entry.id] ?? entry.id}.txt`,
      import.meta.url,
    ),
    'utf8',
  );

interface CallResult {
  model: ModelId;
  entry: string;
  run: number;
  error: string | null;
  fields: number;
  correct: number;
  gaps: number;
  unexpectedGaps: number;
  claimedFound: number;
  evidencePassed: number;
  wrong: { field: string; expected: unknown; got: unknown; reason?: string }[];
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

const apiKey = process.env.ANTHROPIC_API_KEY;
if (apiKey === undefined || apiKey === '') {
  process.stderr.write('ANTHROPIC_API_KEY is not configured; nothing to run.\n');
  process.exit(2);
}

const results: CallResult[] = [];
let spent = 0;

for (const modelId of MODELS) {
  const model = createAnthropicModel({
    apiKey,
    model: modelId,
    effort: EFFORT,
    maxTokens: 8_000,
    timeoutMs: 120_000,
    maxRetries: 2,
  });
  for (const entry of GOLDEN) {
    const text = textOf(entry);
    for (let run = 1; run <= RUNS; run += 1) {
      if (spent > BUDGET_USD)
        throw new Error(`Budget of $${String(BUDGET_USD)} exceeded; stopping.`);
      const base = { model: modelId, entry: entry.id, run };
      try {
        const { outputs, call } = await model.extract({ documentType: entry.documentType, text });
        const validated = validateExtraction(entry.documentType, outputs, text);
        const wrong: CallResult['wrong'] = [];
        let correct = 0;
        for (const result of validated) {
          const expected = entry.fields[result.fieldKey];
          const ok =
            expected?.status === 'found'
              ? result.kind === 'found' && canonicalEquals(result.value, expected.value)
              : result.kind === 'gap';
          if (ok) correct += 1;
          else
            wrong.push({
              field: result.fieldKey,
              expected: expected?.status === 'found' ? expected.value : 'gap',
              got: result.kind === 'found' ? result.value : 'gap',
              ...(result.kind === 'gap' ? { reason: result.reason } : {}),
            });
        }
        const claimed = Object.values(outputs).filter((output) => output.status === 'found').length;
        const inputTokens = call.inputTokens ?? 0;
        const outputTokens = call.outputTokens ?? 0;
        const costUsd =
          (inputTokens * PRICES[modelId].input + outputTokens * PRICES[modelId].output) / 1e6;
        spent += costUsd;
        results.push({
          ...base,
          error: null,
          fields: validated.length,
          correct,
          gaps: validated.filter((result) => result.kind === 'gap').length,
          unexpectedGaps: validated.filter(
            (result) => result.kind === 'gap' && entry.fields[result.fieldKey]?.status === 'found',
          ).length,
          claimedFound: claimed,
          evidencePassed: validated.filter((result) => result.kind === 'found').length,
          wrong,
          latencyMs: call.latencyMs,
          inputTokens,
          outputTokens,
          costUsd,
        });
        process.stdout.write(
          `${modelId} ${entry.id} #${String(run)}: ${String(correct)}/${String(validated.length)} correct, ${String(call.latencyMs)} ms\n`,
        );
      } catch (error) {
        const code = error instanceof ExtractionFailure ? error.code : 'error';
        results.push({
          ...base,
          error: `${code}: ${(error as Error).message}`,
          fields: 0,
          correct: 0,
          gaps: 0,
          unexpectedGaps: 0,
          claimedFound: 0,
          evidencePassed: 0,
          wrong: [],
          latencyMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        });
        process.stdout.write(`${modelId} ${entry.id} #${String(run)}: FAILED ${code}\n`);
      }
    }
  }
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0
    ? 0
    : sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

const summary = MODELS.map((modelId) => {
  const calls = results.filter((result) => result.model === modelId);
  const ok = calls.filter((result) => result.error === null);
  const sum = (pick: (result: CallResult) => number) =>
    ok.reduce((total, result) => total + pick(result), 0);
  return {
    model: modelId,
    calls: calls.length,
    failedCalls: calls.length - ok.length,
    fieldAccuracy: `${String(sum((r) => r.correct))}/${String(sum((r) => r.fields))}`,
    gaps: sum((r) => r.gaps),
    unexpectedGaps: sum((r) => r.unexpectedGaps),
    evidencePassed: `${String(sum((r) => r.evidencePassed))}/${String(sum((r) => r.claimedFound))}`,
    p50LatencyMs: Math.round(median(ok.map((r) => r.latencyMs))),
    inputTokens: sum((r) => r.inputTokens),
    outputTokens: sum((r) => r.outputTokens),
    costUsd: Number(sum((r) => r.costUsd).toFixed(4)),
    costPerDocumentUsd: Number((sum((r) => r.costUsd) / Math.max(ok.length, 1)).toFixed(5)),
    wrong: ok.flatMap((r) => r.wrong.map((w) => ({ entry: r.entry, run: r.run, ...w }))),
  };
});

const outDir = new URL('./results/', import.meta.url);
mkdirSync(outDir, { recursive: true });
const file = new URL(`model-comparison-${new Date().toISOString().slice(0, 10)}.json`, outDir);
writeFileSync(
  file,
  `${JSON.stringify({ effort: EFFORT, runsPerEntry: RUNS, pricesCheckedOn: PRICES_CHECKED, prices: PRICES, summary, calls: results }, null, 2)}\n`,
);
process.stdout.write(
  `\n${JSON.stringify(summary, null, 2)}\nTotal spend: $${spent.toFixed(4)}\nWritten: ${file.pathname}\n`,
);
