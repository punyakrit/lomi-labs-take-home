'use client';

import type { DocumentSummary } from '@lomi/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { ApiError } from '../lib/api.ts';
import { orderDocuments } from '../lib/attention.ts';
import { documentTypeLabel, formatTimestamp } from '../lib/format.ts';
import { useDocuments, useRetry } from '../lib/queries.ts';
import { useAnnounce } from './providers.tsx';
import { ReviewProgress, StatusBadge, statusLabel } from './status.tsx';
import { Button, Notice } from './ui.tsx';
import { UploadDialog } from './upload-dialog.tsx';

/** "1 failed, 2 need review, 1 extracting": what the list asks of the reviewer, in one line. */
function listSummary(documents: readonly DocumentSummary[]): string {
  const failed = documents.filter((document) => document.status === 'failed').length;
  const review = documents.filter(
    (document) => document.status === 'extracted' && document.progress.pending > 0,
  ).length;
  const working = documents.filter(
    (document) => document.status === 'queued' || document.status === 'extracting',
  ).length;
  const parts = [
    failed > 0 ? `${String(failed)} failed` : null,
    review > 0 ? `${String(review)} ${review === 1 ? 'needs' : 'need'} review` : null,
    working > 0 ? `${String(working)} in progress` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? 'Nothing needs your attention.' : `${parts.join(', ')}.`;
}

/** Announces documents whose status changed since the previous poll. */
function useStatusAnnouncements(documents: readonly DocumentSummary[] | undefined) {
  const announce = useAnnounce();
  const previous = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (documents === undefined) return;
    const now = new Map(documents.map((document) => [document.id, document.status]));
    const before = previous.current;
    previous.current = now;
    if (before === null) return;
    const changes = documents
      .filter((document) => {
        const was = before.get(document.id);
        return was !== undefined && was !== document.status;
      })
      .map((document) => `${document.title}: ${statusLabel(document.status).toLowerCase()}.`);
    if (changes.length > 0) announce(changes.join(' '));
  }, [documents, announce]);
}

export function DocumentList() {
  const router = useRouter();
  const query = useDocuments();
  const documents = query.data?.documents;
  useStatusAnnouncements(documents);

  const upload = (
    <UploadDialog
      target={{ kind: 'document' }}
      triggerLabel="Upload document"
      onUploaded={(document) => {
        router.push(`/documents/${document.id}`);
      }}
    />
  );

  return (
    <section aria-labelledby="documents-heading">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 id="documents-heading" className="text-headline font-medium tracking-tight">
            Documents
          </h1>
          <p className="mt-1 min-h-[1.375rem] text-muted">
            {documents === undefined ? '' : listSummary(documents)}
          </p>
        </div>
        {upload}
      </div>

      <div className="mt-6">
        {query.isPending ? (
          <ListSkeleton />
        ) : query.isError ? (
          <Notice
            tone="error"
            title="The documents could not be loaded."
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  void query.refetch();
                }}
              >
                Try again
              </Button>
            }
          >
            {query.error.message}
          </Notice>
        ) : documents === undefined || documents.length === 0 ? (
          <Notice title="No documents yet." action={upload}>
            Upload an invoice, lease or market report as a PDF and its values will be extracted for
            review.
          </Notice>
        ) : (
          <DocumentTable documents={orderDocuments(documents)} />
        )}
      </div>
    </section>
  );
}

function DocumentTable({ documents }: { documents: readonly DocumentSummary[] }) {
  return (
    <>
      <PhoneList documents={documents} />
      <WideTable documents={documents} />
    </>
  );
}

/** Below 640 px: one stacked block per document instead of a table squeezed sideways. */
function PhoneList({ documents }: { documents: readonly DocumentSummary[] }) {
  return (
    <ol
      aria-label="Documents"
      className="divide-y divide-rule rounded-lg border border-rule bg-white sm:hidden"
    >
      {documents.map((document) => (
        <li key={document.id} className="px-4 py-3">
          <Link
            href={`/documents/${document.id}`}
            className="font-medium text-ink underline-offset-2 hover:underline"
          >
            {document.title}
          </Link>
          <p className="text-xs text-muted">
            {documentTypeLabel(document.type)}, version {document.currentVersion.number}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <StatusBadge status={document.status} />
            <ReviewProgress progress={document.progress} status={document.status} />
          </div>
          <RowActions document={document} />
        </li>
      ))}
    </ol>
  );
}

function WideTable({ documents }: { documents: readonly DocumentSummary[] }) {
  return (
    <div className="relative hidden overflow-x-auto rounded-lg border border-rule bg-white sm:block">
      <table className="w-full min-w-[44rem] border-collapse text-left">
        <caption className="sr-only">
          Documents, ordered by what needs attention: failed first, then those with values to
          review, then those in progress.
        </caption>
        <thead>
          <tr className="border-b border-rule text-xs text-muted">
            <th scope="col" className="px-4 py-2 font-medium">
              Document
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Status
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Version
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Review
            </th>
            <th scope="col" className="hidden px-4 py-2 font-medium lg:table-cell">
              Updated
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {documents.map((document) => (
            <DocumentRow key={document.id} document={document} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DocumentRow({ document }: { document: DocumentSummary }) {
  return (
    <tr className="border-b border-rule align-top last:border-b-0">
      <td className="px-4 py-3">
        <Link
          href={`/documents/${document.id}`}
          className="font-medium text-ink underline-offset-2 hover:underline"
        >
          {document.title}
        </Link>
        <div className="text-xs text-muted">{documentTypeLabel(document.type)}</div>
      </td>
      <td className="px-4 py-3">
        <StatusBadge status={document.status} />
      </td>
      <td className="px-4 py-3 tabular-nums">{document.currentVersion.number}</td>
      <td className="px-4 py-3">
        <ReviewProgress progress={document.progress} status={document.status} />
      </td>
      <td className="hidden px-4 py-3 text-xs whitespace-nowrap text-muted tabular-nums lg:table-cell">
        {formatTimestamp(document.updatedAt)}
      </td>
      <td className="px-4 py-3 text-right">
        <RowActions document={document} />
      </td>
    </tr>
  );
}

/** Retry (failed only, with the reason beside it) and a new version upload. */
function RowActions({ document }: { document: DocumentSummary }) {
  const retry = useRetry();
  const retryError = retry.error instanceof ApiError ? retry.error.message : null;
  return (
    <div className="mt-2 sm:mt-0">
      {document.status === 'failed' && document.failure !== null ? (
        <p className="mb-2 text-xs text-failed sm:ml-auto sm:max-w-[16rem] sm:text-right">
          {document.failure.message ?? document.failure.code}
        </p>
      ) : null}
      {retryError === null ? null : (
        <p
          role="alert"
          className="mb-2 text-xs text-failed sm:ml-auto sm:max-w-[16rem] sm:text-right"
        >
          {retryError}
        </p>
      )}
      <div className="flex gap-2 sm:justify-end">
        {document.status === 'failed' ? (
          <Button
            size="sm"
            disabled={retry.isPending}
            aria-label={`Retry extraction of ${document.title}`}
            onClick={() => {
              retry.mutate(document.id);
            }}
          >
            {retry.isPending ? 'Retrying…' : 'Retry'}
          </Button>
        ) : null}
        <UploadDialog
          target={{
            kind: 'version',
            documentId: document.id,
            title: document.title,
            nextNumber: document.currentVersion.number + 1,
          }}
          triggerLabel="New version"
          triggerVariant="secondary"
        />
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div aria-busy="true" className="rounded-lg border border-rule bg-white">
      <p className="sr-only">Loading documents</p>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          className="flex h-[3.75rem] items-center gap-6 border-b border-rule px-4 last:border-b-0"
        >
          <div className="h-3 w-56 rounded bg-subtle" />
          <div className="h-3 w-24 rounded bg-subtle" />
          <div className="h-3 w-32 rounded bg-subtle" />
        </div>
      ))}
    </div>
  );
}
