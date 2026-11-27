# 0016. Default extraction model: Claude Sonnet 5.5

Date: 2026-11-27 · Status: Accepted (Step 2)

## Context

The extraction model was not chosen up front (ADR 0011): the default had to come from measurement. The opt-in comparison (`pnpm --filter @lomi/worker eval:models`, `apps/worker/src/eval/compare-models.ts`) ran each of the four golden entries (three version-1 fixtures and the invoice's version 2, `apps/worker/src/eval/golden.json`) three times on each candidate, with the production prompt (`extraction-v1`), output schema, `effort: low` and `max_tokens: 8000`. Every response went through the same evidence validation as production and was scored against the golden values. A field counts as correct when its validated canonical value equals the golden value, or when an expected gap is a gap.

Model ids from the official models overview; prices (USD per million tokens) from the official pricing page, both read on 2026-11-27: Haiku 5.5 $0.10 input / $0.50 output (prompts up to 100,000 tokens), Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20. Cost uses the `usage` token counts the API returned.

## Results (2026-11-27, 12 calls per model, 63 field checks per model)

| Model               | Field accuracy | Unexpected gaps | Quotes that passed validation | p50 latency | Input tokens | Output tokens | Cost (12 calls) | Cost per document |
| ------------------- | -------------- | --------------- | ----------------------------- | ----------- | ------------ | ------------- | --------------- | ----------------- |
| `claude-haiku-5-5`  | 60/63 (95.2%)  | 3               | 57/60                         | 2,474 ms    | 18,384       | 3,420         | $0.0035         | $0.0003           |
| `claude-sonnet-5-5` | **63/63**      | 0               | **60/60**                     | 2,805 ms    | 18,384       | 3,476         | $0.0715         | $0.0060           |
| `claude-opus-5-5`   | **63/63**      | 0               | **60/60**                     | 3,378 ms    | 18,384       | 3,357         | $0.1407         | $0.0117           |

Every model reported `median_household_income` as not found in all three runs (the 3 expected gaps each). No call failed. Total spend: $0.2158. Raw per-call results: `apps/worker/src/eval/results/model-comparison-2026-11-27.json`.

All three of Haiku's misses were on the lease and all were caught by evidence validation (`quote_not_in_text`): it sometimes quoted text that is not verbatim, for example `("Tenant"). Dana Okafor` for the passage `Dana Okafor ("Tenant")`. No wrong value reached the reviewer; each miss became a gap the reviewer would have to fill by hand.

## Decision

- Default model: `claude-sonnet-5-5` (`DEFAULT_ANTHROPIC_MODEL` in `apps/worker/src/config.ts`), effort `low`. Override with `ANTHROPIC_MODEL` and `ANTHROPIC_EFFORT`.
- Reasons: the same perfect accuracy as Opus 5.5 at half the cost and lower latency. Haiku 5.5 is 20 times cheaper per document but turned 3 of 63 fields into gaps; each gap costs a reviewer far more than the half a cent Sonnet costs per document.
- The server-side refusal fallback stays off: the current refusals-and-fallback page does not say it works with structured output (`output_config.format`), and Haiku 5.5 has no server-side fallback at all. A refusal is recorded as the permanent failure `llm_refusal`, visible and retryable.

## Consequences

- About $0.006 per single-page document at current prices; roughly $60 for 10,000 such documents.
- The sample is small (four short documents, three runs each). The decision is revisited with real data: the comparison script is re-run on every prompt or model change, and in production the reviewer correction rate per field and per model is the quality signal (DESIGN section 11).
- A per-document-type model choice (Haiku for simple, high-volume types) is a cost lever once a type's gap rate on Haiku is measured as acceptable.
- Only effort `low` was measured. Higher effort was not needed for these documents and would add latency and output tokens.
