'use client';

import type { Review, ReviewRequest, Value } from '@lomi/contracts';
import { useId, useState } from 'react';

import { ApiError } from '../lib/api.ts';
import { attentionOf, needsReview } from '../lib/attention.ts';
import { draftFor } from '../lib/correction-input.ts';
import { formatValue, gapReasonText } from '../lib/format.ts';
import { useReview } from '../lib/queries.ts';
import { CorrectionForm, type CorrectionState } from './correction-form.tsx';
import { useAnnounce } from './providers.tsx';
import { ATTENTION_STYLE, AttentionBadge } from './status.tsx';
import { Button } from './ui.tsx';

/** What happened to the reviewer's last submission, said in the row it concerns. */
type Outcome =
  | { kind: 'conflict'; attempted: 'approve' | 'correct' }
  | { kind: 'not_current'; attempted: 'approve' | 'correct'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'replayed' };

/** "Approved" or "Corrected to 6,126.45 USD": the decision, with the value exactly as stored. */
function decision(type: Value['type'], review: Review): string {
  return review.action === 'approve'
    ? 'Approved'
    : `Corrected to ${formatValue(type, review.correctedValue)}`;
}

function reviewText(type: Value['type'], review: Review | null): string {
  if (review === null) return 'Not reviewed';
  return review.origin === 'carried_over'
    ? `${decision(type, review)} (carried over)`
    : decision(type, review);
}

export function ValueItem({
  value,
  documentId,
  versionNumber,
  readOnly,
  selected,
  onSelect,
  correction,
  onCorrectionChange,
}: {
  value: Value;
  documentId: string;
  versionNumber: number;
  /** Older version, or one that stopped being current: nothing can be submitted. */
  readOnly: boolean;
  selected: boolean;
  onSelect: () => void;
  /** The open correction draft for this field, kept by the page across refreshes. */
  correction: CorrectionState | undefined;
  onCorrectionChange: (state: CorrectionState | undefined) => void;
}) {
  const attention = attentionOf(value);
  const pending = needsReview(attention);
  const quiet = attention === 'carried_over';
  const review = useReview(documentId);
  const announce = useAnnounce();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [changing, setChanging] = useState(false);
  const headingId = useId();
  const showActions = !readOnly && (pending || changing || correction !== undefined);

  function submit(request: ReviewRequest) {
    setOutcome(null);
    review.mutate(
      { valueId: value.id, request },
      {
        onSuccess: ({ replayed }) => {
          onCorrectionChange(undefined);
          setChanging(false);
          setOutcome(replayed ? { kind: 'replayed' } : null);
          announce(`${value.label} ${request.action === 'approve' ? 'approved' : 'corrected'}.`);
        },
        onError: (error) => {
          const attempted = request.action;
          if (error instanceof ApiError && error.code === 'REVIEW_CONFLICT') {
            setOutcome({ kind: 'conflict', attempted });
          } else if (error instanceof ApiError && error.code === 'VERSION_NOT_CURRENT') {
            setOutcome({ kind: 'not_current', attempted, message: error.message });
          } else {
            setOutcome({ kind: 'error', message: error.message });
          }
          announce(`${value.label} was not saved.`);
        },
      },
    );
  }

  const approve = () => {
    submit({ action: 'approve', expectedSequence: value.review.current?.sequence ?? null });
  };
  const openCorrection = () => {
    onCorrectionChange({
      draft: draftFor(value.type, value.effectiveValue ?? value.value),
      note: '',
    });
  };
  const validationError =
    review.error instanceof ApiError && review.error.code === 'VALIDATION_FAILED'
      ? (review.error.problem?.errors?.[0]?.message ?? review.error.message)
      : null;

  return (
    <li
      aria-labelledby={headingId}
      data-attention={attention}
      data-field={value.field}
      className={`relative border-b border-rule bg-white last:border-b-0 ${quiet ? 'py-2.5' : 'py-4'} pl-5 pr-4`}
    >
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 w-1 ${ATTENTION_STYLE[attention].stripe}`}
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id={headingId} className={`font-medium ${quiet ? 'text-muted' : 'text-ink'}`}>
          {value.label}
        </h3>
        <AttentionBadge attention={attention} />
        {value.comparison === 'changed' && attention !== 'changed' ? (
          <span className="text-xs text-muted">Changed in this version</span>
        ) : null}
        {!readOnly && !showActions ? (
          <Button
            size="sm"
            variant="quiet"
            className="ml-auto text-xs font-normal text-muted"
            aria-label={`Change decision on ${value.label}`}
            onClick={() => {
              setChanging(true);
            }}
          >
            Change decision
          </Button>
        ) : null}
      </div>

      <ValueBody value={value} versionNumber={versionNumber} quiet={quiet} />

      {value.evidence === null ? null : (
        <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
          <button
            type="button"
            onClick={onSelect}
            aria-pressed={selected}
            className={`-ml-1.5 max-w-full rounded px-1.5 py-0.5 text-left font-mono text-xs break-words ${selected ? 'bg-subtle text-ink ring-1 ring-rule-strong' : 'text-muted hover:bg-subtle'}`}
          >
            <span className="sr-only">Show the passage in the document: </span>“
            {value.evidence.quote}”
          </button>
          {value.evidence.occurrences > 1 ? (
            <span className="text-xs text-muted">
              Appears {value.evidence.occurrences} times; the first is highlighted.
            </span>
          ) : null}
        </div>
      )}

      {value.review.current?.note ? (
        <p className="mt-2 text-xs text-muted">Note: {value.review.current.note}</p>
      ) : null}

      <OutcomeNotice outcome={outcome} value={value} correctionKept={correction !== undefined} />

      {readOnly || !showActions || correction !== undefined ? null : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={approve} disabled={review.isPending}>
            {value.status === 'gap' ? 'Confirm not stated' : 'Approve'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={openCorrection}
            disabled={review.isPending}
          >
            {value.status === 'gap' ? 'Enter value' : 'Correct'}
          </Button>
          {changing ? (
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                setChanging(false);
              }}
            >
              Keep decision
            </Button>
          ) : null}
        </div>
      )}

      {correction === undefined ? null : (
        <CorrectionForm
          label={value.label}
          type={value.type}
          state={correction}
          onChange={onCorrectionChange}
          saving={review.isPending}
          disabled={readOnly}
          serverError={validationError}
          onCancel={() => {
            onCorrectionChange(undefined);
            setOutcome(null);
          }}
          onSubmit={(corrected, note) => {
            submit({
              action: 'correct',
              value: corrected,
              note,
              expectedSequence: value.review.current?.sequence ?? null,
            });
          }}
        />
      )}
    </li>
  );
}

/** The model's note or the parser's reason, unless it only repeats the reason already shown. */
function gapNote(gap: NonNullable<Value['gap']>): string | null {
  if (gap.detail === null) return null;
  if (gap.reason !== 'not_found' && gap.reason !== 'unparseable_value') return null;
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, ' ')
      .trim();
  return plain(gap.detail) === plain(gapReasonText(gap.reason)) ? null : gap.detail;
}

function ValueBody({
  value,
  versionNumber,
  quiet,
}: {
  value: Value;
  versionNumber: number;
  quiet: boolean;
}) {
  const current = value.review.current;
  const corrected = current?.action === 'correct';
  const effective = (
    <p
      className={`tabular-nums ${quiet ? 'mt-0.5 text-sm' : 'mt-1 text-lg font-medium'} ${value.effectiveValue === null ? 'text-muted' : 'text-ink'}`}
    >
      {formatValue(value.type, value.effectiveValue)}
    </p>
  );
  const previous = value.previous;

  return (
    <div>
      {previous !== null && value.comparison !== 'unchanged' ? (
        <div className="mt-1 grid gap-3 sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted">Version {versionNumber}</p>
            {effective}
          </div>
          <div className="rounded bg-canvas px-3 py-2">
            <p className="text-xs text-muted">Version {previous.versionNumber}</p>
            <p className="mt-0.5 tabular-nums text-ink">
              {previous.value === null ? 'Gap' : formatValue(value.type, previous.value)}
            </p>
            <p className="text-xs text-muted">{reviewText(value.type, previous.review)}</p>
          </div>
        </div>
      ) : (
        effective
      )}

      {corrected && value.value === null ? (
        <p className="mt-1 text-xs text-muted">
          Supplied by a reviewer: no passage in the document states it.
        </p>
      ) : corrected ? (
        <p className="mt-1 text-xs text-muted">
          Extracted value:{' '}
          <span className="tabular-nums">{formatValue(value.type, value.value)}</span>
        </p>
      ) : null}

      {value.review.state === 'carried_over' && previous?.review ? (
        <p className="text-xs text-muted">
          {previous.review.action === 'approve' ? 'Approved' : 'Corrected'} in version{' '}
          {previous.versionNumber}; the value and its passage are unchanged.
        </p>
      ) : null}

      {value.gap === null ? null : (
        <div className="mt-1">
          <p className="font-medium text-gap">{gapReasonText(value.gap.reason)}</p>
          {gapNote(value.gap) === null ? null : (
            <p className="mt-0.5 text-muted">{gapNote(value.gap)}</p>
          )}
          {value.gap.rejectedQuote === null ? null : (
            <p className="mt-1 text-xs text-muted">
              The model quoted{' '}
              <span className="font-mono text-ink">“{value.gap.rejectedQuote}”</span>
              {value.gap.rejectedRaw === null ? null : (
                <>
                  {' '}
                  and read <span className="font-mono text-ink">“{value.gap.rejectedRaw}”</span>
                </>
              )}
              , which could not be verified against the text.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function OutcomeNotice({
  outcome,
  value,
  correctionKept,
}: {
  outcome: Outcome | null;
  value: Value;
  correctionKept: boolean;
}) {
  if (outcome === null) return null;
  if (outcome.kind === 'replayed') {
    return (
      <p className="mt-2 text-xs text-muted">
        Already saved: this exact review was recorded before.
      </p>
    );
  }
  const what =
    outcome.kind === 'error'
      ? 'review'
      : outcome.attempted === 'approve'
        ? 'approval'
        : 'correction';
  const kept = correctionKept ? ' Your correction is kept below.' : '';
  const text =
    outcome.kind === 'conflict'
      ? `Someone else reviewed this value while you were deciding. It is now ${reviewText(value.type, value.review.current).toLowerCase()}${value.effectiveValue === null ? '' : `: ${formatValue(value.type, value.effectiveValue)}`}. Your ${what} was not saved.${kept} Check the current decision, then submit again if yours still applies.`
      : outcome.kind === 'not_current'
        ? `${outcome.message} Your ${what} was not saved.${kept}`
        : `${outcome.message} Your ${what} was not saved.${kept}`;
  return (
    <p role="alert" className="mt-3 rounded bg-changed-tint px-3 py-2 text-xs text-changed">
      {text}
    </p>
  );
}
