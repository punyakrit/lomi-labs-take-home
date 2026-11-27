import { z } from 'zod';

import {
  attemptSchema,
  canonicalValueSchema,
  createDocumentFieldsSchema,
  documentDetailSchema,
  documentListSchema,
  documentParamsSchema,
  documentSummarySchema,
  moneyValueSchema,
  progressSchema,
  reviewSchema,
  runSchema,
  valueSchema,
  versionDetailSchema,
  versionParamsSchema,
  versionSummarySchema,
} from './documents.ts';
import { livenessSchema, readinessSchema } from './health.ts';
import { PROBLEM_CONTENT_TYPE, problemSchema } from './problem.ts';
import {
  documentProgressSchema,
  reviewConflictSchema,
  reviewedValueSchema,
  reviewRequestSchema,
  valueParamsSchema,
} from './reviews.ts';

/**
 * The OpenAPI 3.1 description of the HTTP API, generated from the same zod schemas the API
 * validates with (DESIGN section 6). Component schemas come from z.toJSONSchema (JSON Schema
 * 2020-12, the dialect OpenAPI 3.1 uses); only the operation table below is written by hand, and
 * a test in apps/api checks it against the routes the server registers.
 */

type JsonSchema = Record<string, unknown>;

/** Schemas shared by reference, under #/components/schemas/<name>. */
const COMPONENTS = {
  Problem: problemSchema,
  ReviewConflict: reviewConflictSchema,
  MoneyValue: moneyValueSchema,
  CanonicalValue: canonicalValueSchema,
  Attempt: attemptSchema,
  Run: runSchema,
  Review: reviewSchema,
  Progress: progressSchema,
  Value: valueSchema,
  VersionSummary: versionSummarySchema,
  VersionDetail: versionDetailSchema,
  DocumentSummary: documentSummarySchema,
  DocumentList: documentListSchema,
  DocumentDetail: documentDetailSchema,
  DocumentProgress: documentProgressSchema,
  ReviewRequest: reviewRequestSchema,
  ReviewedValue: reviewedValueSchema,
  Liveness: livenessSchema,
  Readiness: readinessSchema,
} as const satisfies Record<string, z.ZodType>;

type ComponentName = keyof typeof COMPONENTS;

const ref = (name: ComponentName): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

interface ResponseSpec {
  readonly description: string;
  /** Response body; omitted for none. A problem response uses application/problem+json. */
  readonly body?: ComponentName | { readonly oneOf: readonly ComponentName[] };
  readonly location?: string;
  /** Adds a Retry-After header (seconds). */
  readonly retryAfter?: boolean;
}

interface OperationSpec {
  readonly method: 'GET' | 'POST';
  /** OpenAPI path template. */
  readonly path: string;
  readonly operationId: string;
  readonly tag: 'Documents' | 'Reviews' | 'Health' | 'Meta';
  readonly summary: string;
  readonly description?: string;
  readonly params?: z.ZodObject;
  readonly body?:
    | { readonly kind: 'json'; readonly schema: ComponentName }
    | { readonly kind: 'pdf-upload'; readonly fields: boolean };
  readonly responses: Readonly<Record<number, ResponseSpec>>;
}

const problem = (description: string): ResponseSpec => ({ description, body: 'Problem' });
const invalid = problem('Invalid path parameter or body (VALIDATION_FAILED).');
const notFound = problem('No such document, version or value (NOT_FOUND).');
const rateLimited: ResponseSpec = {
  description:
    'Too many requests from this address (RATE_LIMITED). Uploads, new versions and retries share one per-IP budget; reviews have their own.',
  body: 'Problem',
  retryAfter: true,
};
const uploadErrors = {
  400: problem('A form field is missing or invalid (VALIDATION_FAILED).'),
  413: problem('The file is larger than the upload limit (PAYLOAD_TOO_LARGE).'),
  415: problem(
    'Not multipart/form-data (UNSUPPORTED_MEDIA_TYPE), or the file is not a PDF (NOT_A_PDF).',
  ),
  429: rateLimited,
} as const;

/** Every operation the API serves. */
export const API_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'POST',
    path: '/documents',
    operationId: 'createDocument',
    tag: 'Documents',
    summary: 'Upload a PDF as a new document',
    description:
      'Creates the document, version 1 and a queued extraction run in one transaction. Extraction happens in the background; poll the document for its status.',
    body: { kind: 'pdf-upload', fields: true },
    responses: {
      201: { description: 'Created.', body: 'DocumentDetail', location: '/documents/{id}' },
      ...uploadErrors,
    },
  },
  {
    method: 'GET',
    path: '/documents',
    operationId: 'listDocuments',
    tag: 'Documents',
    summary: 'List documents with their status and review progress',
    responses: { 200: { description: 'Documents, newest first.', body: 'DocumentList' } },
  },
  {
    method: 'GET',
    path: '/documents/{id}',
    operationId: 'getDocument',
    tag: 'Documents',
    summary: 'Read a document: current version, run, values and version history',
    params: documentParamsSchema,
    responses: {
      200: { description: 'The document.', body: 'DocumentDetail' },
      400: invalid,
      404: notFound,
    },
  },
  {
    method: 'POST',
    path: '/documents/{id}/versions',
    operationId: 'addVersion',
    tag: 'Documents',
    summary: 'Upload a revised PDF as the next version',
    description:
      'The new version becomes current at once; queued or extracting runs of older versions are superseded. Reviews of unchanged values carry over when the new version is extracted.',
    params: documentParamsSchema,
    body: { kind: 'pdf-upload', fields: false },
    responses: {
      201: {
        description: 'Created.',
        body: 'DocumentDetail',
        location: '/documents/{id}/versions/{number}',
      },
      ...uploadErrors,
      404: notFound,
    },
  },
  {
    method: 'GET',
    path: '/documents/{id}/versions/{number}',
    operationId: 'getVersion',
    tag: 'Documents',
    summary: 'Read any version, read-only, with its parsed text',
    params: versionParamsSchema,
    responses: {
      200: { description: 'The version.', body: 'VersionDetail' },
      400: invalid,
      404: notFound,
    },
  },
  {
    method: 'GET',
    path: '/documents/{id}/progress',
    operationId: 'getProgress',
    tag: 'Reviews',
    summary: 'Review progress of the current version',
    description:
      'Counts are over the extracted values, so they are all zero until extraction ends.',
    params: documentParamsSchema,
    responses: {
      200: { description: 'Progress.', body: 'DocumentProgress' },
      400: invalid,
      404: notFound,
    },
  },
  {
    method: 'POST',
    path: '/documents/{id}/retry',
    operationId: 'retryExtraction',
    tag: 'Documents',
    summary: 'Retry a failed extraction of the newest version',
    params: documentParamsSchema,
    responses: {
      202: { description: 'A new run is queued.', body: 'DocumentDetail' },
      400: invalid,
      404: notFound,
      409: problem('The latest run is not failed (RUN_NOT_RETRYABLE).'),
      429: rateLimited,
    },
  },
  {
    method: 'POST',
    path: '/values/{id}/review',
    operationId: 'reviewValue',
    tag: 'Reviews',
    summary: 'Approve or correct an extracted value',
    description:
      'Appends a review; the extracted value is never changed. Send the sequence of the review you last saw (or null). Only values of the current version can be reviewed.',
    params: valueParamsSchema,
    body: { kind: 'json', schema: 'ReviewRequest' },
    responses: {
      201: { description: 'The review was appended.', body: 'ReviewedValue' },
      200: {
        description:
          'An identical review based on the same state already exists; nothing was written.',
        body: 'ReviewedValue',
      },
      400: problem(
        'Invalid body, or the corrected value fails the field type (VALIDATION_FAILED).',
      ),
      404: notFound,
      409: {
        description:
          'The value was reviewed since the sequence you sent (REVIEW_CONFLICT, with the value as it is now), or its version is not current (VERSION_NOT_CURRENT).',
        body: { oneOf: ['ReviewConflict', 'Problem'] },
      },
      429: rateLimited,
    },
  },
  {
    method: 'GET',
    path: '/healthz',
    operationId: 'liveness',
    tag: 'Health',
    summary: 'Liveness',
    responses: { 200: { description: 'The process is alive.', body: 'Liveness' } },
  },
  {
    method: 'GET',
    path: '/readyz',
    operationId: 'readiness',
    tag: 'Health',
    summary: 'Readiness: Postgres required, Redis reported',
    responses: {
      200: { description: 'Ready.', body: 'Readiness' },
      503: { description: 'A required dependency is down.', body: 'Readiness' },
    },
  },
  {
    method: 'GET',
    path: '/openapi.json',
    operationId: 'openApiDocument',
    tag: 'Meta',
    summary: 'This document',
    responses: { 200: { description: 'The OpenAPI 3.1 document.' } },
  },
];

/** z.toJSONSchema adds JSON Schema identifiers that are noise inside an OpenAPI document. */
function strip(schema: JsonSchema): JsonSchema {
  const { $schema: _schema, $id: _id, ...rest } = schema;
  return rest;
}

function componentSchemas(): Record<ComponentName, JsonSchema> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(COMPONENTS)) registry.add(schema, { id });
  const { schemas } = z.toJSONSchema(registry, {
    target: 'draft-2020-12',
    uri: (id) => `#/components/schemas/${id}`,
  });
  return Object.fromEntries(
    Object.entries(schemas).map(([id, schema]) => [id, strip(schema as JsonSchema)]),
  ) as Record<ComponentName, JsonSchema>;
}

function parameters(params: z.ZodObject | undefined): JsonSchema[] {
  if (params === undefined) return [];
  // Input form: what a client sends (the version number arrives as a path string).
  const object = z.toJSONSchema(params, { io: 'input' }) as {
    properties: Record<string, JsonSchema>;
  };
  return Object.entries(object.properties).map(([name, schema]) => ({
    name,
    in: 'path',
    required: true,
    schema,
  }));
}

function requestBody(body: OperationSpec['body']): JsonSchema | undefined {
  if (body === undefined) return undefined;
  if (body.kind === 'json') {
    return { required: true, content: { 'application/json': { schema: ref(body.schema) } } };
  }
  const fields = strip(z.toJSONSchema(createDocumentFieldsSchema, { io: 'input' })) as {
    properties: JsonSchema;
    required?: string[];
  };
  const file = {
    type: 'string',
    contentMediaType: 'application/pdf',
    description: 'The PDF (must start with %PDF- within its first 1024 bytes).',
  };
  const schema = body.fields
    ? {
        type: 'object',
        properties: { ...fields.properties, file },
        required: [...(fields.required ?? []), 'file'],
      }
    : { type: 'object', properties: { file }, required: ['file'] };
  return {
    required: true,
    content: {
      'multipart/form-data': { schema, encoding: { file: { contentType: 'application/pdf' } } },
    },
  };
}

function response(status: number, spec: ResponseSpec): JsonSchema {
  const headers = {
    'x-request-id': {
      description: 'Request id, also in the logs. Sent back when the client supplies one.',
      schema: { type: 'string' },
    },
    ...(spec.retryAfter === true
      ? {
          'Retry-After': {
            description: 'Seconds until the rate limit allows another request.',
            schema: { type: 'integer', minimum: 0 },
          },
        }
      : {}),
    ...(spec.location === undefined
      ? {}
      : {
          Location: {
            description: `URL of the new resource: ${spec.location}`,
            schema: { type: 'string' },
          },
        }),
  };
  if (spec.body === undefined) return { description: spec.description, headers };
  const schema =
    typeof spec.body === 'string' ? ref(spec.body) : { oneOf: spec.body.oneOf.map(ref) };
  const contentType =
    status >= 400 && spec.body !== 'Readiness' ? PROBLEM_CONTENT_TYPE : 'application/json';
  return { description: spec.description, headers, content: { [contentType]: { schema } } };
}

export interface OpenApiDocument {
  readonly openapi: '3.1.0';
  readonly info: { readonly title: string; readonly version: string; readonly description: string };
  readonly tags: readonly { readonly name: string; readonly description: string }[];
  readonly paths: Record<string, Record<string, OpenApiOperation>>;
  readonly components: { readonly schemas: Record<string, JsonSchema> };
}

export interface OpenApiOperation {
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly description?: string;
  readonly parameters?: readonly JsonSchema[];
  readonly requestBody?: { readonly content: Record<string, { readonly schema: JsonSchema }> };
  readonly responses: Record<string, JsonSchema>;
}

/** Builds the document; `version` is the API package version. */
export function buildOpenApiDocument({ version }: { version: string }): OpenApiDocument {
  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  for (const operation of API_OPERATIONS) {
    const params = parameters(operation.params);
    const body = requestBody(operation.body);
    paths[operation.path] = {
      ...paths[operation.path],
      [operation.method.toLowerCase()]: {
        operationId: operation.operationId,
        tags: [operation.tag],
        summary: operation.summary,
        ...(operation.description === undefined ? {} : { description: operation.description }),
        ...(params.length === 0 ? {} : { parameters: params }),
        ...(body === undefined ? {} : { requestBody: body as OpenApiOperation['requestBody'] }),
        responses: Object.fromEntries(
          Object.entries(operation.responses).map(([status, spec]) => [
            status,
            response(Number(status), spec),
          ]),
        ),
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Lomi document extraction API',
      version,
      description:
        'Upload PDFs, read the values extracted from them with their evidence, review them, and upload revised versions; reviews of unchanged values carry over. Errors are RFC 9457 problem details with a stable code.',
    },
    tags: [
      { name: 'Documents', description: 'Uploads, versions, extraction runs and values.' },
      { name: 'Reviews', description: 'Approving and correcting values, and review progress.' },
      { name: 'Health', description: 'Liveness and readiness probes.' },
      { name: 'Meta', description: 'This description.' },
    ],
    paths,
    components: { schemas: componentSchemas() },
  };
}
