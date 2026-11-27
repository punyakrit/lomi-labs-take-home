import type { DocumentStatus, Progress } from '@lomi/contracts';

import type { Attention } from '../lib/attention.ts';

/** One place that maps a state to its name and colour; colour is never used without the name. */
export const ATTENTION_STYLE: Readonly<
  Record<Attention, { label: string; badge: string; stripe: string }>
> = {
  changed: { label: 'Changed', badge: 'bg-changed-tint text-changed', stripe: 'bg-changed-stripe' },
  needs_review: {
    label: 'Needs review',
    badge: 'bg-review-tint text-review',
    stripe: 'bg-review-stripe',
  },
  gap: { label: 'Gap', badge: 'bg-gap-tint text-gap', stripe: 'bg-gap-stripe' },
  approved: {
    label: 'Approved',
    badge: 'bg-approved-tint text-approved',
    stripe: 'bg-approved-stripe',
  },
  corrected: {
    label: 'Corrected',
    badge: 'bg-corrected-tint text-corrected',
    stripe: 'bg-corrected-stripe',
  },
  carried_over: {
    label: 'Carried over',
    badge: 'bg-carried-tint text-carried',
    stripe: 'bg-carried-stripe',
  },
};

const STATUS_STYLE: Readonly<Record<DocumentStatus, { label: string; badge: string }>> = {
  queued: { label: 'Queued', badge: 'bg-processing-tint text-processing' },
  extracting: { label: 'Extracting', badge: 'bg-processing-tint text-processing' },
  extracted: { label: 'Extracted', badge: 'bg-subtle text-ink' },
  failed: { label: 'Failed', badge: 'bg-failed-tint text-failed' },
};

const BADGE =
  'inline-flex min-w-[6.75rem] items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium whitespace-nowrap';

export function AttentionBadge({ attention }: { attention: Attention }) {
  const style = ATTENTION_STYLE[attention];
  return <span className={`${BADGE} ${style.badge}`}>{style.label}</span>;
}

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const style = STATUS_STYLE[status];
  return (
    <span className={`${BADGE} ${style.badge}`}>
      {status === 'extracting' || status === 'queued' ? (
        <span
          aria-hidden="true"
          className={`size-1.5 rounded-full bg-processing ${status === 'extracting' ? 'motion-safe:animate-pulse' : ''}`}
        />
      ) : null}
      {style.label}
    </span>
  );
}

export function statusLabel(status: DocumentStatus): string {
  return STATUS_STYLE[status].label;
}

/** "2 need review" or "All 5 reviewed": the words carry the meaning; the bar is a glance aid. */
export function progressText(progress: Progress, status: DocumentStatus): string {
  if (progress.total === 0) {
    return status === 'failed'
      ? 'No values'
      : status === 'extracted'
        ? 'No values'
        : 'Waiting for values';
  }
  if (progress.pending === 0) return `All ${String(progress.total)} reviewed`;
  return `${String(progress.pending)} of ${String(progress.total)} need review`;
}

export function ReviewProgress({
  progress,
  status,
}: {
  progress: Progress;
  status: DocumentStatus;
}) {
  const segments = [
    { count: progress.approved, className: 'bg-approved-stripe' },
    { count: progress.corrected, className: 'bg-corrected-stripe' },
    { count: progress.carriedOver, className: 'bg-carried-stripe' },
  ];
  const text = progressText(progress, status);
  return (
    <div className="flex items-center gap-3">
      <div
        aria-hidden="true"
        className="flex h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-review-tint"
      >
        {progress.total > 0
          ? segments.map((segment, index) =>
              segment.count > 0 ? (
                <span
                  key={index}
                  className={segment.className}
                  style={{ width: `${String((segment.count / progress.total) * 100)}%` }}
                />
              ) : null,
            )
          : null}
      </div>
      <span
        className={`text-xs whitespace-nowrap ${progress.pending > 0 ? 'font-medium text-review' : 'text-muted'}`}
      >
        {text}
      </span>
    </div>
  );
}
