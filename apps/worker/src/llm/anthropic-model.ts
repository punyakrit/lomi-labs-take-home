import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  buildExtractionPrompt,
  ExtractionFailure,
  extractionOutputSchema,
  type ExtractionModel,
  type FailureCode,
  type ModelCallRecord,
} from '@lomi/core';

export const ANTHROPIC_EFFORTS = ['low', 'medium', 'high'] as const;
export type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number];

export interface AnthropicModelOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly effort: AnthropicEffort;
  readonly maxTokens: number;
  readonly timeoutMs: number;
  /** SDK-level retries for quick blips; the run's own budget handles longer outages. */
  readonly maxRetries: number;
}

/**
 * Anthropic implementation of the model port (ADR 0011). Structured output through
 * `output_config.format` built by the SDK's zod helper. `messages.create` rather than
 * `messages.parse`: parse throws on a refusal or truncated output before the response can be
 * logged, so we check `stop_reason` first and parse ourselves.
 */
export function createAnthropicModel(options: AnthropicModelOptions): ExtractionModel {
  const client = new Anthropic({
    apiKey: options.apiKey,
    timeout: options.timeoutMs,
    maxRetries: options.maxRetries,
  });

  return {
    name: `anthropic:${options.model}`,
    async extract({ documentType, text }, { signal } = {}) {
      const prompt = buildExtractionPrompt(documentType, text);
      const format = zodOutputFormat(extractionOutputSchema(documentType));
      const promptRecord = {
        version: prompt.version,
        model: options.model,
        maxTokens: options.maxTokens,
        effort: options.effort,
        system: prompt.system,
        user: prompt.user,
        outputSchema: format.schema,
      };

      const startedAt = performance.now();
      const elapsed = () => Math.round(performance.now() - startedAt);
      let message: Anthropic.Message & { _request_id?: string | null };
      try {
        message = await client.messages.create(
          {
            model: options.model,
            max_tokens: options.maxTokens,
            system: prompt.system,
            messages: [{ role: 'user', content: prompt.user }],
            output_config: { effort: options.effort, format },
          },
          { signal },
        );
      } catch (error) {
        throw classifyApiError(error, {
          model: options.model,
          prompt: promptRecord,
          rawResponse: null,
          stopReason: null,
          requestId: requestIdOf(error),
          inputTokens: null,
          outputTokens: null,
          usage: null,
          latencyMs: elapsed(),
        });
      }

      const call: ModelCallRecord = {
        model: message.model,
        prompt: promptRecord,
        rawResponse: message,
        stopReason: message.stop_reason,
        requestId: message._request_id ?? null,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        usage: message.usage,
        latencyMs: elapsed(),
      };

      if (message.stop_reason === 'refusal') {
        throw new ExtractionFailure('llm_refusal', 'The model declined to answer.', { call });
      }
      if (message.stop_reason === 'max_tokens') {
        throw new ExtractionFailure(
          'llm_truncated',
          `The response was cut off at max_tokens (${String(options.maxTokens)}).`,
          { call },
        );
      }
      const textBlock = message.content.find((block) => block.type === 'text');
      if (textBlock === undefined) {
        throw new ExtractionFailure('llm_invalid_output', 'The response had no text block.', {
          call,
        });
      }
      try {
        return { outputs: format.parse(textBlock.text).fields, call };
      } catch (error) {
        throw new ExtractionFailure(
          'llm_invalid_output',
          'The response did not match the output schema.',
          { call, cause: error },
        );
      }
    },
  };
}

function requestIdOf(error: unknown): string | null {
  return error instanceof Anthropic.APIError ? (error.requestID ?? null) : null;
}

/** Maps SDK errors to the failure taxonomy, most specific class first. */
export function classifyApiError(error: unknown, call: ModelCallRecord): Error {
  if (error instanceof ExtractionFailure || error instanceof Anthropic.APIUserAbortError) {
    return error;
  }
  const failure = (code: FailureCode, message: string) =>
    new ExtractionFailure(code, message, { call, cause: error });
  const detail = error instanceof Error ? error.message : String(error);

  if (error instanceof Anthropic.AuthenticationError) return failure('llm_auth', detail);
  if (error instanceof Anthropic.PermissionDeniedError) return failure('llm_auth', detail);
  if (error instanceof Anthropic.RateLimitError) return failure('llm_rate_limited', detail);
  if (error instanceof Anthropic.OverloadedError) return failure('llm_overloaded', detail);
  if (error instanceof Anthropic.InternalServerError) return failure('llm_server_error', detail);
  if (error instanceof Anthropic.APIConnectionTimeoutError) return failure('llm_timeout', detail);
  if (error instanceof Anthropic.APIConnectionError) return failure('llm_connection', detail);
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.NotFoundError ||
    error instanceof Anthropic.UnprocessableEntityError
  ) {
    return failure('llm_bad_request', detail);
  }
  if (error instanceof Anthropic.APIError && error.status === 408) {
    return failure('llm_timeout', detail);
  }
  if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500) {
    return failure('llm_server_error', detail);
  }
  return failure('internal_error', detail);
}
