import {
  createDocumentFieldsSchema,
  documentDetailSchema,
  documentListSchema,
  documentParamsSchema,
  versionDetailSchema,
  versionParamsSchema,
} from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';

import { readPdfUpload } from '../http/multipart.ts';
import { parseInput, problems } from '../http/problem.ts';
import { limitedRoute, type RateLimits } from '../http/rate-limit.ts';
import { send } from '../http/send.ts';
import type { DocumentService } from '../services/documents.ts';

/** Routes parse input, call the service and map the result to HTTP; nothing else. */
export function registerDocumentRoutes(
  app: FastifyInstance,
  {
    service,
    maxUploadBytes,
    rateLimits,
  }: { service: DocumentService; maxUploadBytes: number; rateLimits?: RateLimits | undefined },
): void {
  const uploads = limitedRoute(rateLimits, 'uploads');

  app.post('/documents', uploads, async (request, reply) => {
    const upload = await readPdfUpload(request, { maxFileBytes: maxUploadBytes });
    const fields = parseInput(createDocumentFieldsSchema, upload.fields);
    const document = await service.create({ ...fields, file: upload.file });
    reply.header('location', `/documents/${document.id}`);
    return send(reply, 201, documentDetailSchema, document);
  });

  app.post('/documents/:id/versions', uploads, async (request, reply) => {
    const { id } = parseInput(documentParamsSchema, request.params);
    const upload = await readPdfUpload(request, { maxFileBytes: maxUploadBytes });
    const outcome = await service.addVersion(id, upload.file);
    if (outcome === null) throw problems.notFound(`Document ${id} does not exist.`);
    reply.header('location', `/documents/${id}/versions/${String(outcome.versionNumber)}`);
    return send(reply, 201, documentDetailSchema, outcome.document);
  });

  app.post('/documents/:id/retry', uploads, async (request, reply) => {
    const { id } = parseInput(documentParamsSchema, request.params);
    const outcome = await service.retry(id);
    if (outcome.kind === 'missing') throw problems.notFound(`Document ${id} does not exist.`);
    if (outcome.kind === 'not_retryable') throw problems.notRetryable(outcome.status);
    return send(reply, 202, documentDetailSchema, outcome.document);
  });

  app.get('/documents', async (_request, reply) => {
    return send(reply, 200, documentListSchema, await service.list());
  });

  app.get('/documents/:id', async (request, reply) => {
    const { id } = parseInput(documentParamsSchema, request.params);
    const document = await service.get(id);
    if (document === null) throw problems.notFound(`Document ${id} does not exist.`);
    return send(reply, 200, documentDetailSchema, document);
  });

  app.get('/documents/:id/versions/:number', async (request, reply) => {
    const { id, number } = parseInput(versionParamsSchema, request.params);
    const version = await service.getVersion(id, number);
    if (version === null) {
      throw problems.notFound(`Document ${id} has no version ${String(number)}.`);
    }
    return send(reply, 200, versionDetailSchema, version);
  });
}
