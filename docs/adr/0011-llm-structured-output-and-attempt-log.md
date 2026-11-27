# 0011. LLM call: structured output, per-attempt log

Date: 2026-11-27 · Status: Accepted (details verified again in Step 2 against the pinned SDK)

## Context

Extraction must be LLM-based with structured output. The prompt, raw response, model and token usage must be kept for debugging. Runs can have several attempts, and a crash can happen mid-call.

## Decision

- Provider: Anthropic, official TypeScript SDK (`@anthropic-ai/sdk`). The model is configurable with `ANTHROPIC_MODEL`. The default is **not chosen yet**: in Step 2 the opt-in contract test runs all three fixtures on Claude Haiku 5.5, Sonnet 5.5 and Opus 5.5 and records field accuracy against the expected values, gaps, latency, tokens and cost (prices from the official pricing page, with the date checked). The default and its effort setting are chosen from that data in their own ADR.
- Structured output through `client.messages.parse()` with a zod schema per document type (`output_config.format`). The schema is an object with one required property per field: `{ status, raw, quote, note }`, so a field cannot be silently omitted. The document text is sent as delimited data in the user turn; instructions live in the system prompt.
- Check `stop_reason` before reading output: `refusal` and `max_tokens` are permanent failures. Anthropic's server-side refusal fallback is used only if the current documentation confirms it works together with structured output; otherwise it is left out and the reason recorded (checked in Step 2).
- Error taxonomy (in `core`): retryable = rate limit, overloaded, 5xx, connection and timeout errors; permanent = authentication, permission, bad request, not found, refusal, truncation, missing API key. SDK retries stay low; the run-level budget (ADR 0005) handles longer outages.
- Every attempt row stores the prompt (system, user content, schema name and version, model, parameters), raw response JSON, stop reason, request id, token usage and latency.
- A missing `ANTHROPIC_API_KEY` does not stop the worker from starting; runs fail with a clear `llm_not_configured` reason, visible in the UI.
- Tests use a fake adapter behind the same interface; an opt-in contract test calls the real API.

## Consequences

- Any extraction can be replayed and diffed from the database alone.
- The model choice rests on measured accuracy and cost, and is revisited with reviewer correction-rate data once real traffic exists (DESIGN section 11).
