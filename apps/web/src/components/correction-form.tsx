'use client';

import type { CanonicalValue, FieldType } from '@lomi/contracts';
import { useId, type SubmitEvent } from 'react';

import { parseCorrection, type CorrectionDraft } from '../lib/correction-input.ts';
import { Button } from './ui.tsx';

/** Currencies the extraction recognises; "None" stores an amount without a currency. */
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'INR'] as const;

/** The canonical form, exactly as it will be stored, shown before saving. */
export function canonicalText(type: FieldType, value: CanonicalValue): string {
  if (typeof value !== 'string')
    return value.currency === null
      ? `${value.amount} (no currency)`
      : `${value.amount} ${value.currency}`;
  return type === 'percent' ? `${value}%` : value;
}

const HINTS: Readonly<Record<FieldType, string>> = {
  string: 'Text as it should read.',
  date: 'A calendar date; stored as yyyy-mm-dd.',
  money: 'An amount such as 6126.45, and its currency.',
  number: 'A number such as 24 or 1024.5.',
  percent: 'A percentage such as 4.2.',
};

export interface CorrectionState {
  readonly draft: CorrectionDraft;
  readonly note: string;
}

/**
 * A correction for one field, validated with the API's own rule as the reviewer types. The
 * draft lives with the caller, so a conflict or a version change never loses what was typed.
 */
export function CorrectionForm({
  label,
  type,
  state,
  onChange,
  onSubmit,
  onCancel,
  saving,
  disabled,
  serverError,
}: {
  label: string;
  type: FieldType;
  state: CorrectionState;
  onChange: (state: CorrectionState) => void;
  onSubmit: (value: CanonicalValue, note: string | null) => void;
  onCancel: () => void;
  saving: boolean;
  /** The version is no longer current: the draft stays visible but cannot be saved. */
  disabled: boolean;
  serverError: string | null;
}) {
  const ids = { value: useId(), currency: useId(), note: useId(), hint: useId(), preview: useId() };
  const parsed = parseCorrection(type, state.draft);
  const untouched =
    'amount' in state.draft ? state.draft.amount.trim() === '' : state.draft.text.trim() === '';

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed.ok || disabled) return;
    const note = state.note.trim();
    onSubmit(parsed.value, note === '' ? null : note);
  }

  const input =
    'block w-full rounded border border-rule-strong bg-white px-2 py-1.5 tabular-nums disabled:bg-subtle';

  return (
    <form
      onSubmit={submit}
      className="mt-3 rounded border border-rule bg-canvas p-3"
      aria-label={`Correct ${label}`}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[12rem] flex-1">
          <label htmlFor={ids.value} className="block text-xs font-medium">
            {type === 'money' ? 'Amount' : 'Corrected value'}
          </label>
          {'amount' in state.draft ? (
            <input
              id={ids.value}
              inputMode="decimal"
              autoComplete="off"
              value={state.draft.amount}
              disabled={disabled}
              aria-describedby={`${ids.hint} ${ids.preview}`}
              aria-invalid={!parsed.ok && !untouched}
              onChange={(event) => {
                onChange({
                  ...state,
                  draft: {
                    amount: event.target.value,
                    currency: 'amount' in state.draft ? state.draft.currency : '',
                  },
                });
              }}
              className={`mt-1 ${input}`}
            />
          ) : (
            <input
              id={ids.value}
              type={type === 'date' ? 'date' : 'text'}
              inputMode={type === 'number' || type === 'percent' ? 'decimal' : undefined}
              autoComplete="off"
              value={state.draft.text}
              disabled={disabled}
              aria-describedby={`${ids.hint} ${ids.preview}`}
              aria-invalid={!parsed.ok && !untouched}
              onChange={(event) => {
                onChange({ ...state, draft: { text: event.target.value } });
              }}
              className={`mt-1 ${input}`}
            />
          )}
        </div>
        {'amount' in state.draft ? (
          <div className="w-32">
            <label htmlFor={ids.currency} className="block text-xs font-medium">
              Currency
            </label>
            <select
              id={ids.currency}
              value={state.draft.currency}
              disabled={disabled}
              onChange={(event) => {
                onChange({
                  ...state,
                  draft: {
                    amount: 'amount' in state.draft ? state.draft.amount : '',
                    currency: event.target.value,
                  },
                });
              }}
              className={`mt-1 ${input}`}
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
              <option value="">None</option>
            </select>
          </div>
        ) : null}
      </div>
      <p id={ids.hint} className="mt-1 text-xs text-muted">
        {HINTS[type]}
      </p>
      <p
        id={ids.preview}
        aria-live="polite"
        className={`mt-2 min-h-[1.125rem] text-xs ${parsed.ok ? 'text-ink' : 'text-failed'}`}
      >
        {parsed.ok ? (
          <>
            Will be saved as{' '}
            <span className="font-medium tabular-nums">{canonicalText(type, parsed.value)}</span>
          </>
        ) : untouched ? null : (
          parsed.reason
        )}
      </p>

      <label htmlFor={ids.note} className="mt-3 block text-xs font-medium">
        Note <span className="font-normal text-muted">(optional)</span>
      </label>
      <textarea
        id={ids.note}
        rows={2}
        maxLength={2000}
        value={state.note}
        disabled={disabled}
        onChange={(event) => {
          onChange({ ...state, note: event.target.value });
        }}
        className="mt-1 block w-full rounded border border-rule-strong bg-white px-2 py-1.5 disabled:bg-subtle"
      />

      {serverError === null ? null : (
        <p role="alert" className="mt-2 text-xs text-failed">
          {serverError}
        </p>
      )}

      <div className="mt-3 flex gap-2">
        <Button type="submit" size="sm" disabled={!parsed.ok || saving || disabled}>
          {saving ? 'Saving…' : 'Save correction'}
        </Button>
        <Button size="sm" variant="secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
