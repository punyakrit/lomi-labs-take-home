import { canonicalValueSchema } from '@lomi/contracts';
import { DOCUMENT_TYPES, type ModelFieldOutput } from '@lomi/core';
import { z } from 'zod';

import goldenJson from './golden.json' with { type: 'json' };

const goldenFieldSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('found'),
    raw: z.string(),
    quote: z.string(),
    value: canonicalValueSchema,
  }),
  z.strictObject({ status: z.literal('not_found') }),
]);

const goldenSchema = z.strictObject({
  description: z.string(),
  entries: z.array(
    z.strictObject({
      id: z.string(),
      fixtureFile: z.string(),
      documentType: z.enum(DOCUMENT_TYPES),
      /** SHA-256 of the parsed text the entry describes. */
      textSha256: z.string().regex(/^[0-9a-f]{64}$/u),
      fields: z.record(z.string(), goldenFieldSchema),
    }),
  ),
});

export type GoldenEntry = z.infer<typeof goldenSchema>['entries'][number];
export type GoldenField = z.infer<typeof goldenFieldSchema>;

/** The golden file: the correct value of every field of each fixture version. */
export const GOLDEN: readonly GoldenEntry[] = goldenSchema.parse(goldenJson).entries;

/** What a perfect model would answer for this entry. */
export function goldenOutputs(entry: GoldenEntry): Record<string, ModelFieldOutput> {
  return Object.fromEntries(
    Object.entries(entry.fields).map(([key, field]) => [
      key,
      field.status === 'found'
        ? { status: 'found', raw: field.raw, quote: field.quote, note: null }
        : { status: 'not_found', raw: null, quote: null, note: 'Not stated in the document.' },
    ]),
  );
}
