# 0011. LLM call: structured output, per-attempt log

Date: 2026-11-27 · Status: Accepted (details verified again in Step 2 against the pinned SDK)

## Context

Extraction must be LLM-based with structured output. The prompt, raw response, model and token usage must be kept for debugging. Runs can have several attempts, and a crash can happen mid-call.

## Decision

- Provider: Anthropic, official TypeScript SDK (`@anthropic-ai/sdk`). Default model `claude-opus-5-5`, configurable with `ANTHROPIC_MODEL`. Effort set explicitly (start at `low` for single-page extraction; measured against the fixtures before changing).
- Structured output through `client.messages.parse()` with a zod schema per document type (`output_config.format`). The schema is an object with one required property per field: `{ status, raw, quote, note }`, so a field cannot be silently omitted. The document text is sent as delimited data in the user turn; instructions live in the system prompt.
- Check `stop_reason` before reading output: `refusal` and `max_tokens` are permanent failures. Anthropic's server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) is enabled if it works together with structured output on the pinned SDK; verified in Step 2.
- Error taxonomy (in `core`): retryable = rate limit, overloaded, 5xx, connection and timeout errors; permanent = authentication, permission, bad request, not found, refusal, truncation, missing API key. SDK retries stay low; the run-level budget (ADR 0005) handles longer outages.
- Every attempt row stores the prompt (system, user content, schema name and version, model, parameters), raw response JSON, stop reason, request id, token usage and latency.
- A missing `ANTHROPIC_API_KEY` does not stop the worker from starting; runs fail with a clear `llm_not_configured` reason, visible in the UI.
- Tests use a fake adapter behind the same interface; an opt-in contract test calls the real API.

## Consequences

- Any extraction can be replayed and diffed from the database alone.
- Cost per fixture document is well under one cent; the model choice is revisited with correction-rate data (see DESIGN section 11).
