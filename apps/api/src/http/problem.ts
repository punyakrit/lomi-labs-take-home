import {
  PROBLEM_CONTENT_TYPE,
  problemSchema,
  reviewedValueSchema,
  type Problem,
  type ProblemCode,
  type ReviewedValue,
} from '@lomi/contracts';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

/** An expected failure, rendered as RFC 9457 problem details with a stable code. */
export class ProblemError extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly title: string;
  readonly detail: string | undefined;
  readonly errors: readonly FieldIssue[] | undefined;
  /** RFC 9457 extension members, already validated against their contract schema. */
  readonly extensions: Readonly<Record<string, unknown>>;

  constructor(
    status: number,
    code: ProblemCode,
    title: string,
    detail?: string,
    errors?: readonly FieldIssue[],
    extensions: Readonly<Record<string, unknown>> = {},
  ) {
    super(detail ?? title);
    this.name = 'ProblemError';
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = detail;
    this.errors = errors;
    this.extensions = extensions;
  }
}

export const problems = {
  notFound: (detail: string) => new ProblemError(404, 'NOT_FOUND', 'Not found', detail),
  validation: (detail: string, errors?: readonly FieldIssue[]) =>
    new ProblemError(400, 'VALIDATION_FAILED', 'Invalid request', detail, errors),
  unsupportedMediaType: (detail: string) =>
    new ProblemError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported media type', detail),
  notAPdf: () =>
    new ProblemError(
      415,
      'NOT_A_PDF',
      'Not a PDF',
      'The uploaded file does not start with a PDF header (%PDF-).',
    ),
  tooLarge: (detail: string) =>
    new ProblemError(413, 'PAYLOAD_TOO_LARGE', 'Payload too large', detail),
  notRetryable: (status: string) =>
    new ProblemError(
      409,
      'RUN_NOT_RETRYABLE',
      'Run not retryable',
      `Only a failed extraction can be retried; the latest run of the newest version is ${status}.`,
    ),
  rateLimited: (detail: string) =>
    new ProblemError(429, 'RATE_LIMITED', 'Too many requests', detail),
  versionNotCurrent: (versionNumber: number, currentVersionNumber: number) =>
    new ProblemError(
      409,
      'VERSION_NOT_CURRENT',
      'Version not current',
      `This value belongs to version ${String(versionNumber)}; only values of the current version ${String(currentVersionNumber)} can be reviewed.`,
    ),
  reviewConflict: (value: ReviewedValue) =>
    new ProblemError(
      409,
      'REVIEW_CONFLICT',
      'Review conflict',
      'The value was reviewed since the state you sent; reload it and decide again.',
      undefined,
      { value: reviewedValueSchema.parse(value) },
    ),
};

/** Parses request input with a zod schema; failures become a 400 listing each field. */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.infer<Schema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const errors = result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    message: issue.message,
  }));
  throw problems.validation('One or more fields are invalid.', errors);
}

/** Fastify and @fastify/multipart error codes that are the client's fault. */
const CLIENT_ERRORS: Readonly<Record<string, () => ProblemError>> = {
  FST_REQ_FILE_TOO_LARGE: () => problems.tooLarge('The file exceeds the upload size limit.'),
  FST_FILES_LIMIT: () => problems.tooLarge('Only one file may be uploaded.'),
  FST_PARTS_LIMIT: () => problems.tooLarge('Too many multipart parts.'),
  FST_FIELDS_LIMIT: () => problems.tooLarge('Too many form fields.'),
  FST_ERR_CTP_BODY_TOO_LARGE: () => problems.tooLarge('The request body is too large.'),
  FST_INVALID_MULTIPART_CONTENT_TYPE: () =>
    problems.unsupportedMediaType('Send multipart/form-data with a "file" part.'),
  FST_ERR_CTP_INVALID_MEDIA_TYPE: () =>
    problems.unsupportedMediaType('This content type is not supported here.'),
  FST_MP_PREMATURE_CLOSE: () => problems.validation('The upload ended before it was complete.'),
  FST_PROTO_VIOLATION: () => problems.validation('A form field name is not allowed.'),
};

function toProblemError(error: unknown): ProblemError | null {
  if (error instanceof ProblemError) return error;
  const code = (error as Partial<FastifyError> | null)?.code;
  const known = code === undefined ? undefined : CLIENT_ERRORS[code];
  if (known) return known();
  const status = (error as Partial<FastifyError> | null)?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return problems.validation((error as Error).message);
  }
  return null;
}

function render(error: ProblemError, request: FastifyRequest): Problem {
  const problem = problemSchema.parse({
    type: `/problems/${error.code.toLowerCase().replaceAll('_', '-')}`,
    title: error.title,
    status: error.status,
    detail: error.detail,
    instance: request.url,
    code: error.code,
    errors: error.errors,
  });
  return { ...error.extensions, ...problem };
}

function send(reply: FastifyReply, request: FastifyRequest, error: ProblemError): FastifyReply {
  return reply.code(error.status).type(PROBLEM_CONTENT_TYPE).send(render(error, request));
}

/**
 * Every error leaves the API as problem details. Expected failures keep their status; anything
 * else is logged with its stack and returned as a generic 500 without internals.
 */
export function registerProblemHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    send(reply, request, problems.notFound(`No route for ${request.method} ${request.url}.`)),
  );

  app.setErrorHandler((error, request, reply) => {
    const problem = toProblemError(error);
    if (problem !== null) {
      request.log.info({ code: problem.code, status: problem.status }, 'request rejected');
      return send(reply, request, problem);
    }
    request.log.error({ err: error }, 'request failed');
    return send(
      reply,
      request,
      new ProblemError(
        500,
        'INTERNAL_ERROR',
        'Internal server error',
        'The request could not be completed.',
      ),
    );
  });
}
