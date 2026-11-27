import { z } from 'zod';

/** `GET /healthz`. */
export const livenessSchema = z.object({ status: z.literal('ok') });

/** `GET /readyz`: overall status and each dependency check (200 when ready, 503 otherwise). */
export const readinessSchema = z.object({
  status: z.enum(['ok', 'error']),
  checks: z.record(z.string(), z.enum(['ok', 'error'])),
});

export type Readiness = z.infer<typeof readinessSchema>;
