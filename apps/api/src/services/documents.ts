import type { DocumentDetail, DocumentList, VersionDetail } from '@lomi/contracts';
import type { DocumentType } from '@lomi/core';
import {
  addVersion,
  createDocument,
  getDocument,
  getVersion,
  listDocuments,
  retryRun,
  type PdfFile,
  type PrismaClient,
} from '@lomi/db';

import type { RunDispatcher } from '../queue/dispatcher.ts';
import { toDocumentDetail, toDocumentSummary, toVersionDetail } from './mappers.ts';

export interface CreateDocumentCommand {
  readonly type: DocumentType;
  readonly title?: string | undefined;
  readonly file: PdfFile;
}

export interface NewVersionOutcome {
  readonly document: DocumentDetail;
  readonly versionNumber: number;
}

export type RetryOutcome =
  | { readonly kind: 'retried'; readonly document: DocumentDetail }
  | { readonly kind: 'not_retryable'; readonly status: string }
  | { readonly kind: 'missing' };

export interface DocumentService {
  create(command: CreateDocumentCommand): Promise<DocumentDetail>;
  addVersion(documentId: string, file: PdfFile): Promise<NewVersionOutcome | null>;
  list(): Promise<DocumentList>;
  get(documentId: string): Promise<DocumentDetail | null>;
  getVersion(documentId: string, number: number): Promise<VersionDetail | null>;
  /** A new run for the newest version when its latest run failed; the failed run is kept. */
  retry(documentId: string): Promise<RetryOutcome>;
}

/**
 * Document use cases. Each write is one Postgres transaction (in @lomi/db); only after it commits
 * is the run handed to the dispatcher, whose failure never fails the request (ADR 0004).
 */
export function createDocumentService(deps: {
  db: PrismaClient;
  dispatcher: RunDispatcher;
}): DocumentService {
  const { db, dispatcher } = deps;

  async function readBack(documentId: string): Promise<DocumentDetail> {
    const document = await getDocument(db, documentId);
    if (document === null) throw new Error(`Document ${documentId} disappeared after commit`);
    return toDocumentDetail(document);
  }

  return {
    async create(command) {
      const created = await createDocument(db, {
        type: command.type,
        title: command.title ?? titleFromFileName(command.file.fileName),
        file: command.file,
        trigger: 'upload',
      });
      await dispatcher.dispatch(created.runId);
      return readBack(created.documentId);
    },

    async addVersion(documentId, file) {
      const created = await addVersion(db, documentId, file);
      if (created === null) return null;
      await dispatcher.dispatch(created.runId);
      return { document: await readBack(documentId), versionNumber: created.versionNumber };
    },

    async list() {
      const documents = await listDocuments(db);
      return { documents: documents.map(toDocumentSummary) };
    },

    async get(documentId) {
      const document = await getDocument(db, documentId);
      return document === null ? null : toDocumentDetail(document);
    },

    async getVersion(documentId, number) {
      const version = await getVersion(db, documentId, number);
      return version === null ? null : toVersionDetail(version);
    },

    async retry(documentId) {
      const result = await retryRun(db, documentId);
      if (result.kind !== 'retried') return result;
      await dispatcher.dispatch(result.runId);
      return { kind: 'retried', document: await readBack(documentId) };
    },
  };
}

/** Default title for an upload without one: the file name without its extension. */
export function titleFromFileName(fileName: string): string {
  const title = fileName.replace(/\.pdf$/iu, '').trim();
  return title === '' ? 'Untitled document' : title.slice(0, 200);
}
