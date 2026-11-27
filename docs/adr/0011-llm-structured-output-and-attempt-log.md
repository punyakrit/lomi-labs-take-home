# 0011. LLM call: structured output, per-attempt log

Date: 2026-11-27 · Status: Accepted (details verified again in Step 2 against the pinned SDK)

## Context

Extraction must be LLM-based with structured output. The prompt, raw response, model and token usage must be kept for debugging. Runs can have several attempts, and a crash can happen mid-call.

## Decision

- Provider: Anthropic, official TypeScript SDK (`@anthropic-ai/sdk` 1.14.0). The model is configurable with `ANTHROPIC_MODEL`; the default, `claude-sonnet-5-5` at effort `low`, was chosen from a measured comparison of Haiku 5.5, Sonnet 5.5 and Opus 5.5 ([ADR 0016](0016-default-model-claude-sonnet-5-5.md)).
- Structured output through `output_config.format`, built with the SDK's `zodOutputFormat` from a zod schema per document type. The call is `client.messages.create`, not `messages.parse`, because `parse` throws on a refusal or truncated output before the response can be logged; we check `stop_reason`, then parse. The schema is an object with one required property per field: `{ status, raw, quote, note }`, so a field cannot be silently omitted. The document text is sent as delimited data in the user turn; instructions live in the system prompt.
- Check `stop_reason` before reading output: `refusal` and `max_tokens` are permanent failures. Anthropic's server-side refusal fallback is **not used**: the refusals-and-fallback page (read 2026-11-27) says nothing about structured output, and Claude Haiku 5.5 has no server-side fallback at all.
- Error taxonomy (in `core`): retryable = rate limit, overloaded, 5xx, connection and timeout errors; permanent = authentication, permission, bad request, not found, refusal, truncation, missing API key. SDK retries stay low; the run-level budget (ADR 0005) handles longer outages.
- Every attempt row stores the prompt (system, user content, schema name and version, model, parameters), raw response JSON, stop reason, request id, token usage and latency.
- A missing `ANTHROPIC_API_KEY` does not stop the worker from starting; runs fail with a clear `llm_not_configured` reason, visible in the UI.
- Tests use a fake adapter behind the same interface; an opt-in contract test calls the real API.

## Consequences

- Any extraction can be replayed and diffed from the database alone.
- The model choice rests on measured accuracy and cost, and is revisited with reviewer correction-rate data once real traffic exists (DESIGN section 11).
