import { z } from 'zod';

import { ANTHROPIC_EFFORTS } from './llm/anthropic-model.ts';

/**
 * Default model, chosen from the measured comparison in docs/adr/0016 (accuracy, gaps, latency,
 * tokens and cost on the fixtures, 2026-11-27).
 */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

/** Compose passes unset variables as empty strings; treat those as unset. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  WORKER_HEALTH_HOST: z.string().min(1).default('0.0.0.0'),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).default(3002),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/u }),
  REDIS_URL: z.url({ protocol: /^rediss?$/u }),
  BULLMQ_PREFIX: z.string().min(1).default('bull'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  /** Lease and heartbeat (ADR 0005): a crashed worker's run is re-claimable after the lease. */
  RUN_LEASE_MS: z.coerce.number().int().min(1_000).default(30_000),
  RUN_HEARTBEAT_MS: z.coerce.number().int().min(100).default(10_000),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(100).default(10_000),
  RETRY_BACKOFF_BASE_MS: z.coerce.number().int().min(0).default(5_000),
  RETRY_BACKOFF_MAX_MS: z.coerce.number().int().min(0).default(60_000),
  /** On SIGTERM, in-flight runs get this long to finish before their lease is released. */
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).default(20_000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(28_000),
  /** `fake` is for tests and chaos runs only; it is never the default. */
  LLM_PROVIDER: z.enum(['anthropic', 'fake']).default('anthropic'),
  ANTHROPIC_API_KEY: optional(z.string().min(1)),
  ANTHROPIC_MODEL: optional(z.string().min(1)).transform(
    (value) => value ?? DEFAULT_ANTHROPIC_MODEL,
  ),
  ANTHROPIC_EFFORT: z.enum(ANTHROPIC_EFFORTS).default('low'),
  ANTHROPIC_MAX_TOKENS: z.coerce.number().int().min(256).default(8_000),
  ANTHROPIC_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(1),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(90_000),
  FAKE_LLM_LATENCY_MS: z.coerce.number().int().min(0).default(0),
  /**
   * Model calls allowed per UTC day across all workers (a public demo's cost cap). A run that
   * would exceed it fails visibly with llm_daily_limit. Unset or 0: no cap.
   */
  LLM_DAILY_CALL_LIMIT: optional(z.coerce.number().int().min(0)).transform((value) =>
    value === undefined || value === 0 ? null : value,
  ),
});

export type WorkerConfig = z.infer<typeof envSchema>;

/** Parses configuration from the environment once at startup; throws with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid worker environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
