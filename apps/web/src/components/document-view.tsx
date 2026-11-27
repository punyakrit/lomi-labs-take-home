'use client';

import type { DocumentDetail, VersionDetail } from '@lomi/contracts';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { ApiError } from '../lib/api.ts';
import { orderValues, summarise } from '../lib/attention.ts';
import { documentTypeLabel, formatTimestamp } from '../lib/format.ts';
import { keys, useDocument, useRetry, useVersion } from '../lib/queries.ts';
import type { CorrectionState } from './correction-form.tsx';
import { DocumentText } from './document-text.tsx';
import { useAnnounce } from './providers.tsx';
import { StatusBadge } from './status.tsx';
import { Button, Notice } from './ui.tsx';
import { UploadDialog } from './upload-dialog.tsx';
import { ValueItem } from './value-item.tsx';

/**
 * One document at one version. On /documents/:id the page pins the version that was current when
 * it opened: if someone uploads a newer one, the reviewer is told and chooses when to switch, so
 * nothing they are typing disappears. /documents/:id/versions/:n shows version n.
 */
export function DocumentView({
  documentId,
  requestedVersion,
}: {
  documentId: string;
  requestedVersion: number | null;
}) {
  const router = useRouter();
  const documentQuery = useDocument(documentId);
  const current = documentQuery.data?.currentVersion.number;
  const [pinned, setPinned] = useState<number | null>(null);
  // Pin the first current version seen (state adjusted during render, not in an effect).
  if (requestedVersion === null && pinned === null && current !== undefined) setPinned(current);

  const viewed = requestedVersion ?? pinned ?? current;
  const versionQuery = useVersion(documentId, viewed);
  const version = versionQuery.data?.number === viewed ? versionQuery.data : undefined;

  // Drafts by field, so a correction survives a conflict refresh or a switch to a newer version.
  const [drafts, setDrafts] = useState<Record<string, CorrectionState>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useVersionSettled(documentId, version);

  if (documentQuery.isPending) return <DetailSkeleton />;
  if (documentQuery.isError) {
    const missing = documentQuery.error instanceof ApiError && documentQuery.error.status === 404;
    return (
      <Notice
        tone={missing ? 'neutral' : 'error'}
        title={missing ? 'This document does not exist.' : 'The document could not be loaded.'}
        action={
          missing ? (
            <Link href="/" className="font-medium underline">
              Back to documents
            </Link>
          ) : (
            <Button variant="secondary" onClick={() => void documentQuery.refetch()}>
              Try again
            </Button>
          )
        }
      >
        {missing ? 'It may have been opened from an old link.' : documentQuery.error.message}
      </Notice>
    );
  }

  const loaded = documentQuery.data;
  const isCurrent = viewed === current;
  const newer =
    requestedVersion === null && pinned !== null && current !== undefined && current > pinned;

  return (
    <article aria-labelledby="document-title">
      <Header
        document={loaded}
        viewed={viewed ?? loaded.currentVersion.number}
        isCurrent={isCurrent}
        onUploaded={(updated) => {
          if (requestedVersion === null) setPinned(updated.currentVersion.number);
          else router.push(`/documents/${documentId}`);
        }}
      />

      {newer ? (
        <Banner>
          Version {current} was uploaded. This page still shows version {pinned}, which is now
          read-only.{' '}
          <Button
            variant="quiet"
            onClick={() => {
              setPinned(current);
            }}
          >
            Show version {current}
          </Button>
        </Banner>
      ) : !isCurrent ? (
        <Banner>
          Version {viewed} is read-only history. Version {current} is current.{' '}
          <Link
            href={`/documents/${documentId}`}
            className="font-medium underline underline-offset-2"
          >
            Go to version {current}
          </Link>
        </Banner>
      ) : null}

      {versionQuery.isError ? (
        <div className="mt-6">
          <Notice
            tone={
              versionQuery.error instanceof ApiError && versionQuery.error.status === 404
                ? 'neutral'
                : 'error'
            }
            title={
              versionQuery.error instanceof ApiError && versionQuery.error.status === 404
                ? `Version ${String(viewed)} does not exist.`
                : 'This version could not be loaded.'
            }
            action={
              <Button variant="secondary" onClick={() => void versionQuery.refetch()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : version === undefined ? (
        <DetailSkeleton compact />
      ) : (
        <VersionBody
          document={loaded}
          version={version}
          isCurrent={isCurrent}
          selectedId={selectedId}
          onSelect={setSelectedId}
          drafts={drafts}
          onDraftChange={(field, state) => {
            setDrafts((all) => {
              const { [field]: _removed, ...rest } = all;
              return state === undefined ? rest : { ...rest, [field]: state };
            });
          }}
        />
      )}
    </article>
  );
}

/** When the viewed version's run settles, refresh the document and say what happened. */
function useVersionSettled(documentId: string, version: VersionDetail | undefined) {
  const client = useQueryClient();
  const announce = useAnnounce();
  const previous = useRef<{ number: number; status: string } | null>(null);
  useEffect(() => {
    if (version === undefined) return;
    const before = previous.current;
    previous.current = { number: version.number, status: version.status };
    if (before?.number !== version.number || before.status === version.status) return;
    void client.invalidateQueries({ queryKey: keys.document(documentId), exact: true });
    void client.invalidateQueries({ queryKey: keys.documents });
    if (version.status === 'extracted') {
      const summary = summarise(version.values);
      announce(`Version ${String(version.number)} extracted. ${summary.headline ?? ''}`);
    } else if (version.status === 'failed') {
      announce(`Extraction of version ${String(version.number)} failed.`);
    } else if (version.status === 'extracting') {
      announce(`Extracting version ${String(version.number)}.`);
    }
  }, [client, announce, documentId, version]);
}

function Header({
  document,
  viewed,
  isCurrent,
  onUploaded,
}: {
  document: DocumentDetail;
  viewed: number;
  isCurrent: boolean;
  onUploaded: (document: DocumentDetail) => void;
}) {
  const viewedSummary = document.versions.find((version) => version.number === viewed);
  return (
    <header>
      <nav aria-label="Breadcrumb" className="text-xs">
        <Link href="/" className="text-muted underline-offset-2 hover:text-ink hover:underline">
          Documents
        </Link>
      </nav>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 id="document-title" className="text-lg font-medium tracking-tight">
            {document.title}
          </h1>
          <p className="mt-0.5 text-xs text-muted">
            {documentTypeLabel(document.type)}
            {viewedSummary === undefined ? null : (
              <>
                , {viewedSummary.fileName}, uploaded {formatTimestamp(viewedSummary.createdAt)}
              </>
            )}
          </p>
        </div>
        {isCurrent ? (
          <UploadDialog
            target={{
              kind: 'version',
              documentId: document.id,
              title: document.title,
              nextNumber: document.currentVersion.number + 1,
            }}
            triggerLabel="Upload new version"
            triggerVariant="secondary"
            onUploaded={onUploaded}
          />
        ) : null}
      </div>
      {document.versions.length > 1 ? (
        <nav aria-label="Versions" className="mt-3 flex flex-wrap gap-1">
          {document.versions.map((version) => {
            const isViewed = version.number === viewed;
            const isLatest = version.number === document.currentVersion.number;
            return (
              <Link
                key={version.id}
                href={`/documents/${document.id}/versions/${String(version.number)}`}
                aria-current={isViewed ? 'page' : undefined}
                className={`rounded px-2.5 py-1 text-xs font-medium ${isViewed ? 'bg-ink text-white' : 'text-ink hover:bg-subtle'}`}
              >
                Version {version.number}
                {isLatest
                  ? ' (current)'
                  : version.run?.status === 'superseded'
                    ? ' (superseded)'
                    : ''}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="mt-4 rounded border border-rule bg-white px-4 py-2.5 text-sm">
      {children}
    </p>
  );
}

function VersionBody({
  document,
  version,
  isCurrent,
  selectedId,
  onSelect,
  drafts,
  onDraftChange,
}: {
  document: DocumentDetail;
  version: VersionDetail;
  isCurrent: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  drafts: Readonly<Record<string, CorrectionState>>;
  onDraftChange: (field: string, state: CorrectionState | undefined) => void;
}) {
  const ordered = orderValues(version.values);
  return (
    <>
      <RunSummary document={document} version={version} isCurrent={isCurrent} />
      {version.values.length === 0 ? null : (
        <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
          <section
            aria-labelledby="values-heading"
            className="overflow-hidden rounded-lg border border-rule"
          >
            <h2 id="values-heading" className="sr-only">
              Values, most urgent first
            </h2>
            <ol>
              {ordered.map((value) => (
                <ValueItem
                  key={value.id}
                  value={value}
                  documentId={document.id}
                  versionNumber={version.number}
                  readOnly={!isCurrent}
                  selected={selectedId === value.id}
                  onSelect={() => {
                    onSelect(value.id);
                  }}
                  correction={drafts[value.field]}
                  onCorrectionChange={(state) => {
                    onDraftChange(value.field, state);
                  }}
                />
              ))}
            </ol>
          </section>
          <div className="lg:sticky lg:top-4">
            <DocumentText
              text={version.text}
              values={version.values}
              selectedId={selectedId}
              fileName={version.fileName}
              versionNumber={version.number}
            />
          </div>
        </div>
      )}
    </>
  );
}

/** The sentence at the top: what needs review, or what the extraction is doing. */
function RunSummary({
  document,
  version,
  isCurrent,
}: {
  document: DocumentDetail;
  version: VersionDetail;
  isCurrent: boolean;
}) {
  const retry = useRetry();
  const summary = summarise(version.values);
  const run = version.run;

  let headline: string;
  let detail: ReactNode = summary.detail;
  let action: ReactNode = null;
  if (version.status === 'queued' || version.status === 'extracting') {
    headline =
      version.status === 'queued'
        ? `Version ${String(version.number)} is queued`
        : `Extracting version ${String(version.number)}`;
    detail = 'Values appear here when extraction finishes, usually within a few seconds.';
  } else if (version.status === 'failed') {
    headline = 'Extraction failed';
    detail = run?.failure?.message ?? run?.failure?.code ?? 'The extraction did not finish.';
    if (isCurrent && run?.retryable === true) {
      action = (
        <Button
          onClick={() => {
            retry.mutate(document.id);
          }}
          disabled={retry.isPending}
        >
          {retry.isPending ? 'Retrying…' : 'Retry extraction'}
        </Button>
      );
    }
  } else if (version.status === 'superseded') {
    headline = 'Not extracted';
    detail = 'A newer version was uploaded before this one finished, so it was never extracted.';
  } else {
    headline = summary.headline ?? 'No values were extracted';
    if (detail === null && summary.needReview > 0) {
      detail = isCurrent
        ? 'Check each value against its passage in the document, then approve or correct it.'
        : null;
    }
  }

  return (
    <section aria-labelledby="summary-heading" className="mt-6 min-h-[4.25rem]">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="summary-heading" className="text-headline font-medium tracking-tight">
          {headline}
        </h2>
        {version.status === 'extracted' || version.status === 'superseded' ? null : (
          <StatusBadge status={version.status} />
        )}
      </div>
      {detail === null ? null : <p className="mt-1 text-muted">{detail}</p>}
      {retry.error === null ? null : (
        <p role="alert" className="mt-2 text-failed">
          {retry.error.message}
        </p>
      )}
      {action === null ? null : <div className="mt-3">{action}</div>}
    </section>
  );
}

function DetailSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div aria-busy="true" className="mt-6">
      <p className="sr-only">Loading</p>
      {compact ? null : <div className="h-5 w-72 rounded bg-subtle" />}
      <div className="mt-6 h-8 w-96 max-w-full rounded bg-subtle" />
      <div className="mt-6 grid gap-6 lg:grid-cols-[7fr_5fr]">
        <div className="h-80 rounded-lg border border-rule bg-white" />
        <div className="h-80 rounded-lg border border-rule bg-white" />
      </div>
    </div>
  );
}
