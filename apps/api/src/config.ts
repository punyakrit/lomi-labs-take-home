import { z } from 'zod';

const MEBIBYTE = 1024 * 1024;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/u }),
  REDIS_URL: z.url({ protocol: /^rediss?$/u }),
  /** BullMQ key prefix; tests use their own to stay isolated. */
  BULLMQ_PREFIX: z.string().min(1).default('bull'),
  /** Upper bound on the post-commit enqueue; the reconciler covers anything slower (ADR 0004). */
  ENQUEUE_TIMEOUT_MS: z.coerce.number().int().positive().default(1_000),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * MEBIBYTE),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

export type ApiConfig = z.infer<typeof envSchema>;

/** Parses configuration from the environment once at startup; throws with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid API environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
