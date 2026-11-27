import {
  DOCUMENT_TYPES,
  FIELD_TYPES,
  GAP_REASONS,
  REVIEW_ACTIONS,
  REVIEW_ORIGINS,
} from '@lomi/core';
import { describe, expect, it } from 'vitest';

import {
  DocumentType,
  FieldType,
  GapReason,
  ReviewAction,
  ReviewOrigin,
} from './generated/prisma/client.ts';

describe('database enums match the domain constants in @lomi/core', () => {
  it.each([
    ['document_type', DocumentType, DOCUMENT_TYPES],
    ['field_type', FieldType, FIELD_TYPES],
    ['gap_reason', GapReason, GAP_REASONS],
    ['review_action', ReviewAction, REVIEW_ACTIONS],
    ['review_origin', ReviewOrigin, REVIEW_ORIGINS],
  ] as const)('%s', (_name, databaseEnum, domainValues) => {
    expect(Object.values(databaseEnum).sort()).toEqual([...domainValues].sort());
  });
});
