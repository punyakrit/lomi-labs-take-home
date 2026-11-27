import {
  documentParamsSchema,
  documentProgressSchema,
  reviewedValueSchema,
  reviewRequestSchema,
  valueParamsSchema,
} from '@lomi/contracts';
import type { FastifyInstance } from 'fastify';

import { parseInput, problems } from '../http/problem.ts';
import { limitedRoute, type RateLimits } from '../http/rate-limit.ts';
import { send } from '../http/send.ts';
import type { ReviewService } from '../services/reviews.ts';

/** Review routes: parse input, call the service, map the outcome to HTTP. */
export function registerReviewRoutes(
  app: FastifyInstance,
  { service, rateLimits }: { service: ReviewService; rateLimits?: RateLimits | undefined },
): void {
  app.post('/values/:id/review', limitedRoute(rateLimits, 'reviews'), async (request, reply) => {
    const { id } = parseInput(valueParamsSchema, request.params);
    const body = parseInput(reviewRequestSchema, request.body);
    const outcome = await service.review(id, body);
    switch (outcome.kind) {
      case 'created':
        return send(reply, 201, reviewedValueSchema, outcome.value);
      case 'replayed':
        return send(reply, 200, reviewedValueSchema, outcome.value);
      case 'conflict':
        throw problems.reviewConflict(outcome.value);
      case 'not_current':
        throw problems.versionNotCurrent(outcome.versionNumber, outcome.currentVersionNumber);
      case 'invalid_value':
        throw problems.validation('The corrected value is not valid for this field.', [
          { path: 'value', message: outcome.reason },
        ]);
      case 'missing':
        throw problems.notFound(`Value ${id} does not exist.`);
    }
  });

  app.get('/documents/:id/progress', async (request, reply) => {
    const { id } = parseInput(documentParamsSchema, request.params);
    const progress = await service.progress(id);
    if (progress === null) throw problems.notFound(`Document ${id} does not exist.`);
    return send(reply, 200, documentProgressSchema, progress);
  });
}
