# 0018. OpenAPI 3.1 generated from the contracts, served with a local docs page

Date: 2026-11-27 · Status: Accepted

## Context

The API needs a machine-readable description and a page people can read. A hand-written OpenAPI file drifts from the code; generating it from Fastify route schemas would mean writing every schema twice (zod for validation, JSON Schema for Fastify) or adopting a zod-to-Fastify type provider for this alone. The zod schemas in `packages/contracts` are already the single source of truth: the API validates input and every response with them, and the web app parses responses with them.

## Decision

- `packages/contracts` builds the document (`buildOpenApiDocument`). Component schemas come from the contract schemas through `z.toJSONSchema` with a registry, target JSON Schema 2020-12, which is OpenAPI 3.1's dialect. Path parameters use the schemas' input form (what a client sends). Only the operation table (paths, statuses, descriptions) is written by hand.
- The API serves it at `/openapi.json` and through Swagger UI at `/docs` (`@fastify/swagger` in static mode, `@fastify/swagger-ui`, assets served from the package, no CDN).
- Registering a route that the operation table does not describe throws during startup (an `onRoute` hook), so a new route without documentation fails every test that builds the app. A unit test checks the reverse: every documented operation is served.
- A contracts test validates the generated document against the official OpenAPI 3.1 schema (`@seriousme/openapi-schema-validator`, dev dependency only).

## Consequences

- Schemas cannot drift from the code: they are the code. The hand-written part is small and checked in both directions.
- `@fastify/swagger`'s TypeScript types describe OpenAPI 3.0 documents; static mode serves our 3.1 object unchanged, so the API casts it once, with a comment.
- Response schemas say `additionalProperties: false` because responses are parsed through the contract (unknown keys are stripped); clients that validate strictly will reject new fields until they update, which is the usual trade-off of a precise schema.
