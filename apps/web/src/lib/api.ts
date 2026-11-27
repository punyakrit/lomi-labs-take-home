import {
  documentDetailSchema,
  documentListSchema,
  problemSchema,
  reviewConflictSchema,
  reviewedValueSchema,
  versionDetailSchema,
  type DocumentDetail,
  type DocumentList,
  type Problem,
  type ReviewedValue,
  type ReviewRequest,
  type VersionDetail,
} from '@lomi/contracts';
import type { z } from 'zod';

/**
 * The browser's API client. Every request goes to the same-origin proxy under /api (ADR 0014),
 * and every response is parsed with the contract schema before the UI sees it.
 */

/** A failed request, with the API's problem details when it sent them. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: Problem['code'] | null;
  readonly problem: Problem | null;
  /** On 409 REVIEW_CONFLICT: the value as it is now. */
  readonly conflict: ReviewedValue | null;

  constructor(
    status: number,
    message: string,
    problem: Problem | null,
    conflict: ReviewedValue | null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = problem?.code ?? null;
    this.problem = problem;
    this.conflict = conflict;
  }
}

const UNREACHABLE = 'The server could not be reached. Check your connection and try again.';

async function failure(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const conflict = reviewConflictSchema.safeParse(body);
  if (conflict.success) {
    return new ApiError(
      response.status,
      conflict.data.detail ?? conflict.data.title,
      conflict.data,
      conflict.data.value,
    );
  }
  const parsed = problemSchema.safeParse(body);
  if (parsed.success) {
    return new ApiError(
      response.status,
      parsed.data.detail ?? parsed.data.title,
      parsed.data,
      null,
    );
  }
  return new ApiError(
    response.status,
    `The request failed with status ${String(response.status)}.`,
    null,
    null,
  );
}

async function call<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  init?: RequestInit,
): Promise<{ status: number; body: z.infer<Schema> }> {
  let response: Response;
  try {
    const headers = new Headers(init?.headers);
    headers.set('accept', 'application/json');
    response = await fetch(`/api${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, UNREACHABLE, null, null);
  }
  if (!response.ok) throw await failure(response);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) {
    // A contract mismatch is a bug, not something to render: fail visibly.
    throw new Error(`The API sent an unexpected response for ${path}.`);
  }
  return { status: response.status, body: parsed.data };
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export const api = {
  async listDocuments(): Promise<DocumentList> {
    return (await call('/documents', documentListSchema)).body;
  },
  async getDocument(id: string): Promise<DocumentDetail> {
    return (await call(`/documents/${encodeURIComponent(id)}`, documentDetailSchema)).body;
  },
  async getVersion(id: string, number: number): Promise<VersionDetail> {
    return (
      await call(
        `/documents/${encodeURIComponent(id)}/versions/${String(number)}`,
        versionDetailSchema,
      )
    ).body;
  },
  /** `form` holds `type`, optional `title` and `file`. */
  async createDocument(form: FormData): Promise<DocumentDetail> {
    return (await call('/documents', documentDetailSchema, { method: 'POST', body: form })).body;
  },
  /** `form` holds `file`. */
  async addVersion(id: string, form: FormData): Promise<DocumentDetail> {
    return (
      await call(`/documents/${encodeURIComponent(id)}/versions`, documentDetailSchema, {
        method: 'POST',
        body: form,
      })
    ).body;
  },
  async retry(id: string): Promise<DocumentDetail> {
    return (
      await call(`/documents/${encodeURIComponent(id)}/retry`, documentDetailSchema, {
        method: 'POST',
      })
    ).body;
  },
  /** `replayed`: the same review already existed (a double submit); nothing new was written. */
  async review(
    valueId: string,
    request: ReviewRequest,
  ): Promise<{ value: ReviewedValue; replayed: boolean }> {
    const { status, body } = await call(
      `/values/${encodeURIComponent(valueId)}/review`,
      reviewedValueSchema,
      json(request),
    );
    return { value: body, replayed: status === 200 };
  },
};
