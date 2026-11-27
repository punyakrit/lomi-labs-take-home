import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  buildExtractionPrompt,
  ExtractionFailure,
  fieldsFor,
  type ExtractionModel,
  type FailureCode,
  type ModelCallRecord,
  type ModelFieldOutput,
} from '@lomi/core';

import { GOLDEN, goldenOutputs } from '../eval/golden.ts';

/**
 * Deterministic stand-in for the LLM, for tests and chaos runs only (ADR 0011). Never the
 * default: the worker selects it only when LLM_PROVIDER=fake.
 *
 * Without a script it answers like a perfect model for the fixtures (golden file, matched by the
 * SHA-256 of the text) and `not_found` for everything else. A text containing
 * `FAKE-LLM:FAIL-ONCE:<failure_code>` fails with that code on its first call in this process.
 */
export type FakeStep =
  | {
      readonly kind: 'respond';
      /** Defaults to the golden answer for the text. */
      readonly outputs?: Readonly<Record<string, ModelFieldOutput>>;
      /** Called when the call starts, so a test knows the run is in flight. */
      readonly onCall?: () => void;
      /** Holds the call open until resolved, so tests can act while it is in flight. */
      readonly waitFor?: Promise<void>;
    }
  | { readonly kind: 'fail'; readonly code: FailureCode; readonly message?: string };

export interface FakeModelOptions {
  readonly latencyMs?: number;
  /** One step per call, in order; afterwards the default behaviour applies. */
  readonly script?: readonly FakeStep[];
}

export interface FakeModel extends ExtractionModel {
  /** Number of extract calls made, including failed ones. */
  readonly calls: () => number;
}

const FAIL_ONCE = /FAKE-LLM:FAIL-ONCE:([a-z_]+)/u;

export function createFakeModel(options: FakeModelOptions = {}): FakeModel {
  const script = [...(options.script ?? [])];
  const failedOnce = new Set<string>();
  let calls = 0;

  return {
    name: 'fake',
    calls: () => calls,
    async extract({ documentType, text }, { signal } = {}) {
      calls += 1;
      const startedAt = performance.now();
      const step = script.shift();
      if (step?.kind === 'respond') step.onCall?.();
      if ((options.latencyMs ?? 0) > 0) await delay(options.latencyMs, undefined, { signal });
      if (step?.kind === 'respond' && step.waitFor !== undefined)
        await abortable(step.waitFor, signal);
      signal?.throwIfAborted();

      const textHash = createHash('sha256').update(text).digest('hex');
      const prompt = buildExtractionPrompt(documentType, text);
      const record = (rawResponse: unknown): ModelCallRecord => ({
        model: 'fake',
        prompt: { version: prompt.version, system: prompt.system, user: prompt.user },
        rawResponse,
        stopReason: 'end_turn',
        requestId: null,
        inputTokens: null,
        outputTokens: null,
        usage: null,
        latencyMs: Math.round(performance.now() - startedAt),
      });

      if (step?.kind === 'fail') {
        throw new ExtractionFailure(step.code, step.message ?? `Fake model failure: ${step.code}`, {
          call: record(null),
        });
      }
      const marker = FAIL_ONCE.exec(text)?.[1] as FailureCode | undefined;
      if (step === undefined && marker !== undefined && !failedOnce.has(textHash)) {
        failedOnce.add(textHash);
        throw new ExtractionFailure(marker, `Fake model failure (once): ${marker}`, {
          call: record(null),
        });
      }

      const golden = GOLDEN.find((entry) => entry.textSha256 === textHash);
      const outputs =
        step?.kind === 'respond' && step.outputs !== undefined
          ? step.outputs
          : golden !== undefined
            ? goldenOutputs(golden)
            : allNotFound(documentType);
      return { outputs, call: record({ outputs }) };
    },
  };
}

function allNotFound(documentType: Parameters<typeof fieldsFor>[0]) {
  return Object.fromEntries(
    fieldsFor(documentType).map((field) => [
      field.key,
      { status: 'not_found', raw: null, quote: null, note: 'Fake model: not in the golden file.' },
    ]),
  ) as Record<string, ModelFieldOutput>;
}

async function abortable(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return promise;
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
