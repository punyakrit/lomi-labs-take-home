import { z } from 'zod';

/** Stable machine-readable error codes returned in problem details. */
export const PROBLEM_CODES = [
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'UNSUPPORTED_MEDIA_TYPE',
  'PAYLOAD_TOO_LARGE',
  'NOT_A_PDF',
  'RUN_NOT_RETRYABLE',
  'VERSION_NOT_CURRENT',
  'REVIEW_CONFLICT',
  /** Per-IP rate limit on uploads, retries or reviews (a public demo's abuse protection). */
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  /** Only from the web app's same-origin proxy: the API could not be reached (ADR 0014). */
  'API_UNAVAILABLE',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** RFC 9457 problem details, served as application/problem+json. */
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.enum(PROBLEM_CODES),
  /** Field-level validation issues, when code is VALIDATION_FAILED. */
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export type Problem = z.infer<typeof problemSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
