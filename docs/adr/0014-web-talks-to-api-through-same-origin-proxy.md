# 0014. Web talks to the API through a same-origin proxy

Date: 2026-11-27 · Status: Accepted (implementation verified in Step 4)

## Context

The browser needs the API. Calling it directly needs CORS and an API URL baked into the client bundle at build time (`NEXT_PUBLIC_*`), so the same image cannot run in Compose and in a deployment. Next.js rewrites in `next.config` are also resolved at build time.

## Decision

The web app exposes `/api/*` as a Route Handler that forwards to `API_URL`, read from the environment at request time. The browser only ever talks to its own origin.

## Consequences

- No CORS, one image for every environment, API not required to be public.
- One extra hop inside the cluster (negligible), and the proxy must stream multipart uploads rather than buffer them.
