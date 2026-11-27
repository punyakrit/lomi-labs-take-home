import type { ExtractionModel } from '@lomi/core';

import type { WorkerConfig } from '../config.ts';
import { createAnthropicModel } from './anthropic-model.ts';
import { createFakeModel } from './fake-model.ts';

export interface LlmStatus {
  readonly provider: WorkerConfig['LLM_PROVIDER'];
  readonly model: string;
  /** Whether a model can be called. Never includes the key itself. */
  readonly configured: boolean;
}

/** Picks the model from configuration. No key means no model: runs fail with llm_not_configured. */
export function selectModel(config: WorkerConfig): {
  model: ExtractionModel | null;
  status: LlmStatus;
} {
  if (config.LLM_PROVIDER === 'fake') {
    return {
      model: createFakeModel({ latencyMs: config.FAKE_LLM_LATENCY_MS }),
      status: { provider: 'fake', model: 'fake', configured: true },
    };
  }
  const status = {
    provider: 'anthropic' as const,
    model: config.ANTHROPIC_MODEL,
    configured: config.ANTHROPIC_API_KEY !== undefined,
  };
  if (config.ANTHROPIC_API_KEY === undefined) return { model: null, status };
  return {
    model: createAnthropicModel({
      apiKey: config.ANTHROPIC_API_KEY,
      model: config.ANTHROPIC_MODEL,
      effort: config.ANTHROPIC_EFFORT,
      maxTokens: config.ANTHROPIC_MAX_TOKENS,
      timeoutMs: config.LLM_TIMEOUT_MS,
      maxRetries: config.ANTHROPIC_MAX_RETRIES,
    }),
    status,
  };
}
