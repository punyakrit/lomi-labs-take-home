import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

/** Responses are validated against the contract before they leave (a mismatch is a 500). */
export function send<Schema extends z.ZodType>(
  reply: FastifyReply,
  status: number,
  schema: Schema,
  body: z.infer<Schema>,
): FastifyReply {
  return reply.code(status).send(schema.parse(body));
}
