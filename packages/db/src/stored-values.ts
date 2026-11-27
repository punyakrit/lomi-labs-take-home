import type { CanonicalValue } from '@lomi/core';
import { z } from 'zod';

import { Prisma } from './generated/prisma/client.ts';

/**
 * Canonical values are stored as JSON (`extracted_value.value`, `review.corrected_value`). They
 * are read back through this schema rather than cast, so a malformed row fails loudly.
 */
const storedCanonicalValue = z.union([
  z.string(),
  z.strictObject({ amount: z.string(), currency: z.string().nullable() }),
]);

export function readCanonicalValue(json: Prisma.JsonValue): CanonicalValue {
  return storedCanonicalValue.parse(json);
}

export function toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null || value === undefined
    ? Prisma.JsonNull
    : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);
}
