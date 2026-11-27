import { createHash } from 'node:crypto';

import type { DocumentType } from '@lomi/core';

import type { PrismaClient } from './client.ts';
import type { RunTrigger } from './generated/prisma/client.ts';

/** A PDF as received; validated (size, magic bytes) by the caller before it gets here. */
export interface PdfFile {
  readonly fileName: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface CreateDocumentInput {
  readonly type: DocumentType;
  readonly title: string;
  /** Stable external id (fixture id) for idempotent seeding; omit for uploads. */
  readonly externalRef?: string;
  readonly file: PdfFile;
  readonly trigger: Extract<RunTrigger, 'upload' | 'seed'>;
}

/** What a write created. `runId` is also the BullMQ job id (ADR 0004). */
export interface NewVersion {
  readonly documentId: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly runId: string;
  /** Active runs of older versions that this upload superseded (ADR 0009). */
  readonly supersededRunIds: readonly string[];
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * Creates a document, its version 1 with the file, and a queued extraction run, in one
 * transaction. No parsing, no LLM, no Redis: the run row is the durable intent (ADR 0004).
 */
export async function createDocument(
  db: PrismaClient,
  input: CreateDocumentInput,
): Promise<NewVersion> {
  return db.$transaction(async (tx) => {
    const document = await tx.document.create({
      data: {
        type: input.type,
        title: input.title,
        externalRef: input.externalRef ?? null,
        latestVersionNumber: 1,
      },
      select: { id: true },
    });
    const version = await tx.documentVersion.create({
      data: {
        documentId: document.id,
        number: 1,
        fileName: input.file.fileName,
        sizeBytes: input.file.bytes.byteLength,
        sha256: sha256(input.file.bytes),
        file: { create: { bytes: input.file.bytes } },
      },
      select: { id: true },
    });
    const run = await tx.extractionRun.create({
      data: { versionId: version.id, trigger: input.trigger },
      select: { id: true },
    });
    return {
      documentId: document.id,
      versionId: version.id,
      versionNumber: 1,
      runId: run.id,
      supersededRunIds: [],
    };
  });
}

/**
 * Adds the next version of a document with a queued run, and in the same transaction supersedes
 * every queued or extracting run of older versions (ADR 0009). Incrementing the document's
 * version counter takes a row lock, so concurrent uploads of one document get dense, unique
 * numbers. Returns null when the document does not exist.
 */
export async function addVersion(
  db: PrismaClient,
  documentId: string,
  file: PdfFile,
): Promise<NewVersion | null> {
  return db.$transaction(async (tx) => {
    const counter = await tx.$queryRaw<{ latest_version_number: number }[]>`
      UPDATE "document"
      SET "latest_version_number" = "latest_version_number" + 1, "updated_at" = now()
      WHERE "id" = ${documentId}::uuid
      RETURNING "latest_version_number"`;
    const number = counter[0]?.latest_version_number;
    if (number === undefined) return null;

    const version = await tx.documentVersion.create({
      data: {
        documentId,
        number,
        fileName: file.fileName,
        sizeBytes: file.bytes.byteLength,
        sha256: sha256(file.bytes),
        file: { create: { bytes: file.bytes } },
      },
      select: { id: true },
    });
    const superseded = await tx.extractionRun.updateManyAndReturn({
      where: {
        status: { in: ['queued', 'extracting'] },
        version: { documentId, number: { lt: number } },
      },
      data: {
        status: 'superseded',
        finishedAt: new Date(),
        currentAttemptId: null,
        leaseExpiresAt: null,
      },
      select: { id: true },
    });
    const run = await tx.extractionRun.create({
      data: { versionId: version.id, trigger: 'upload' },
      select: { id: true },
    });
    return {
      documentId,
      versionId: version.id,
      versionNumber: number,
      runId: run.id,
      supersededRunIds: superseded.map((row) => row.id),
    };
  });
}
