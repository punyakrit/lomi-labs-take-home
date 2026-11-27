import { z } from 'zod';

/**
 * Server-side configuration of the web app, from the environment only. Parsed on first use and
 * at server start (instrumentation.ts), so a bad value fails loudly instead of on some request.
 */
const schema = z.object({
  /** Where the proxy forwards /api/* (ADR 0014). Read at runtime, never baked into the bundle. */
  API_URL: z.url(),
  API_PROXY_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
});

export type WebConfig = z.infer<typeof schema>;

let cached: WebConfig | undefined;

export function webConfig(): WebConfig {
  cached ??= schema.parse(process.env);
  return cached;
}
