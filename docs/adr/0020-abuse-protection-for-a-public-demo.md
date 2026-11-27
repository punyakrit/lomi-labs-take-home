# 0020. Abuse protection for a public demo

Date: 2026-11-27 · Status: Accepted

## Context

The demo will be public, with no authentication (a non-goal). Anyone can upload PDFs, each of which spends an LLM call, and post reviews, each of which adds a row. The protection must be configurable, fail visibly, and keep the existing invariants: Redis holds only jobs, Postgres is the system of record.

## Decision

- **Per-IP rate limits in the API**: uploads, new versions and retries share one budget (they all can spend LLM calls); reviews have their own. Over the limit, `429` problem details `RATE_LIMITED` with `Retry-After`. `@fastify/rate-limit` with a small shared in-memory store: the plugin's memory store keeps one store per route, so a group would not share its budget across routes, and a Redis store would break invariant 1.
- **The client IP comes from `X-Forwarded-For` only through trusted proxies**, configured as addresses (`TRUSTED_PROXIES`). Caddy ignores client-sent forwarding headers and sets the client address; the web proxy passes it on; the API trusts the private Docker ranges in the production overlay, where it has no public port. Fastify 5.12 rejects hop-count trust, because it lets a direct client spoof the header.
- **A daily cap on LLM calls, in Postgres**: one counter row per UTC day, reserved before each call by a single `INSERT ... ON CONFLICT DO UPDATE ... WHERE calls < limit` statement, so concurrent workers never overshoot. Over the cap, the run fails with `llm_daily_limit` and a message saying when to retry; the UI shows it with Retry.
- The existing upload limits stay (10 MiB, `%PDF-` header), and Caddy cuts bodies over 12 MB before they reach the app.

## Consequences

- Rate-limit counters reset when the API restarts and are per instance. Acceptable for one instance; a horizontally scaled API would need a shared store outside the job queue (a Postgres table, or a separate Redis).
- People behind one NAT share a budget. The defaults (20 uploads per hour, 300 reviews per 10 minutes) are generous for a reviewer and small for a script.
- Calls that fail still count against the daily cap, because they still cost.
- Resetting demo data keeps the day's counter, so a reset cannot be used to reopen the budget.
