import {
  canonicalEquals,
  validateCorrection,
  type CanonicalValue,
  type FieldType,
} from '@lomi/core';

import type { PrismaClient } from './client.ts';
import { Prisma } from './generated/prisma/client.ts';
import { readCanonicalValue, toJson } from './stored-values.ts';

/** A reviewer's decision on one value (ADR 0007). The note is trimmed; empty means none. */
export type ReviewInput =
  | { readonly action: 'approve'; readonly note: string | null }
  | { readonly action: 'correct'; readonly value: CanonicalValue; readonly note: string | null };

export type ReviewResult =
  /** A new review row was appended. */
  | { readonly kind: 'created'; readonly reviewId: string; readonly sequence: bigint }
  /** The same review was already written against the same state: nothing was written. */
  | { readonly kind: 'replayed'; readonly reviewId: string; readonly sequence: bigint }
  /** The value has been reviewed since the state the client saw. */
  | { readonly kind: 'conflict'; readonly currentSequence: bigint | null }
  | {
      readonly kind: 'not_current';
      readonly versionNumber: number;
      readonly currentVersionNumber: number;
    }
  | { readonly kind: 'invalid_value'; readonly reason: string }
  | { readonly kind: 'missing' };

interface LockedValue {
  field_type: FieldType;
  version_number: number;
  latest_version_number: number;
}

/**
 * Appends a review with optimistic concurrency (ADR 0017). `expectedSequence` is the sequence of
 * the value's effective review as the client last saw it, or null if it saw none.
 *
 * - Equal to the current latest: the review is appended, recording what it was based on.
 * - Otherwise, if the latest review is a reviewer review identical to this one and based on the
 *   same state, the request is a replay (a double click or a client retry): nothing is written.
 * - Otherwise the client is stale: conflict.
 *
 * The value row is locked so reviews of one value serialise; the document row is share-locked,
 * so an upload of a newer version (which updates it) either commits first and the review sees
 * `not_current`, or waits until the review has committed. A unique index on
 * (value_id, based_on_sequence) backs the check in the database.
 */
export async function reviewValue(
  db: PrismaClient,
  input: {
    readonly valueId: string;
    readonly expectedSequence: bigint | null;
    readonly review: ReviewInput;
  },
): Promise<ReviewResult> {
  try {
    return await appendReview(db, input);
  } catch (error) {
    // Only reachable if the lock in appendReview were bypassed: the unique index on
    // (value_id, based_on_sequence) rejected a second review based on the same state.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { kind: 'conflict', currentSequence: null };
    }
    throw error;
  }
}

function appendReview(
  db: PrismaClient,
  input: Parameters<typeof reviewValue>[1],
): Promise<ReviewResult> {
  return db.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<LockedValue[]>`
      SELECT v."field_type", dv."number" AS "version_number", d."latest_version_number"
      FROM "extracted_value" v
      JOIN "document_version" dv ON dv."id" = v."version_id"
      JOIN "document" d ON d."id" = dv."document_id"
      WHERE v."id" = ${input.valueId}::uuid
      FOR UPDATE OF v FOR SHARE OF d`;
    if (locked === undefined) return { kind: 'missing' };

    const review = normaliseInput(locked.field_type, input.review);
    if (!review.ok) return { kind: 'invalid_value', reason: review.reason };
    if (locked.version_number !== locked.latest_version_number) {
      return {
        kind: 'not_current',
        versionNumber: locked.version_number,
        currentVersionNumber: locked.latest_version_number,
      };
    }

    // Read after the lock is held: READ COMMITTED gives this statement a fresh snapshot.
    const latest = await tx.review.findFirst({
      where: { valueId: input.valueId },
      orderBy: { sequence: 'desc' },
      select: {
        id: true,
        sequence: true,
        basedOnSequence: true,
        action: true,
        correctedValue: true,
        note: true,
        origin: true,
      },
    });
    const expected = input.expectedSequence ?? 0n;
    const current = latest?.sequence ?? 0n;

    if (current !== expected) {
      const replay =
        latest !== null &&
        latest.origin === 'reviewer' &&
        latest.basedOnSequence === expected &&
        sameReview(latest, review.value);
      return replay
        ? { kind: 'replayed', reviewId: latest.id, sequence: latest.sequence }
        : { kind: 'conflict', currentSequence: latest?.sequence ?? null };
    }

    const created = await tx.review.create({
      data: {
        valueId: input.valueId,
        action: review.value.action,
        correctedValue:
          review.value.action === 'correct' ? toJson(review.value.value) : Prisma.DbNull,
        note: review.value.note,
        origin: 'reviewer',
        basedOnSequence: expected,
      },
      select: { id: true, sequence: true },
    });
    return { kind: 'created', reviewId: created.id, sequence: created.sequence };
  });
}

type NormalisedInput =
  | { readonly ok: true; readonly value: ReviewInput }
  | { readonly ok: false; readonly reason: string };

function normaliseInput(type: FieldType, review: ReviewInput): NormalisedInput {
  const trimmed = review.note?.trim() ?? '';
  const note = trimmed === '' ? null : trimmed;
  if (review.action === 'approve') return { ok: true, value: { action: 'approve', note } };
  const corrected = validateCorrection(type, review.value);
  if (!corrected.ok) return { ok: false, reason: corrected.reason };
  return { ok: true, value: { action: 'correct', value: corrected.value, note } };
}

function sameReview(
  stored: { action: string; correctedValue: Prisma.JsonValue; note: string | null },
  review: ReviewInput,
): boolean {
  if (stored.action !== review.action || stored.note !== review.note) return false;
  if (review.action === 'approve') return true;
  return canonicalEquals(readCanonicalValue(stored.correctedValue), review.value);
}
