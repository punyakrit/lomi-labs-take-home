import type { DocumentType } from './document-types.ts';
import type { ModelFieldOutput } from './validate-field.ts';

/**
 * The port the worker uses to ask a model for field values (ADR 0011). Implementations: the
 * Anthropic adapter and a deterministic fake for tests and chaos runs (apps/worker).
 */
export interface ExtractionModel {
  /** Provider and model, e.g. "anthropic:claude-…" or "fake". */
  readonly name: string;
  /**
   * Resolves with per-field outputs and the call record. Rejects with an ExtractionFailure carrying
   * a classified code; `failure.call` holds the record when a response was received.
   */
  extract(
    request: ExtractionRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExtractionResult>;
}

export interface ExtractionRequest {
  readonly documentType: DocumentType;
  /** The version's parsed text, exactly as stored. */
  readonly text: string;
}

export interface ExtractionResult {
  readonly outputs: Readonly<Record<string, ModelFieldOutput>>;
  readonly call: ModelCallRecord;
}

/** Everything needed to replay and debug one model call; stored on the attempt row. */
export interface ModelCallRecord {
  readonly model: string;
  /** Prompt version, system and user content, schema and parameters. */
  readonly prompt: unknown;
  /** The raw response body, when one was received. */
  readonly rawResponse: unknown;
  readonly stopReason: string | null;
  readonly requestId: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly usage: unknown;
  readonly latencyMs: number;
}
