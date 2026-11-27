import { validateCorrection, type CanonicalValue, type FieldType } from '@lomi/contracts';

/** What the correction form holds: one text field, or an amount and a currency for money. */
export type CorrectionDraft =
  { readonly text: string } | { readonly amount: string; readonly currency: string };

export type ParsedCorrection =
  | { readonly ok: true; readonly value: CanonicalValue }
  | { readonly ok: false; readonly reason: string };

/** "1,024.5" becomes "1024.5"; malformed grouping such as "1,00" is left for the rule to reject. */
function ungroup(decimal: string): string {
  return /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(decimal) ? decimal.replaceAll(',', '') : decimal;
}

/**
 * Turns what a reviewer typed into the canonical value the API stores, using the API's own rule
 * (validateCorrection from the contracts). People may type "$6,126.45" or "4.2 %"; the form
 * shows the canonical result before anything is sent.
 */
export function parseCorrection(type: FieldType, draft: CorrectionDraft): ParsedCorrection {
  if ('amount' in draft) {
    const amount = ungroup(draft.amount.trim().replace(/^[$€£]\s*/u, ''));
    if (amount === '') return { ok: false, reason: 'Enter an amount.' };
    const currency = draft.currency.trim() === '' ? null : draft.currency.trim();
    return validateCorrection('money', { amount, currency });
  }
  const text = draft.text.trim();
  switch (type) {
    case 'number':
      return validateCorrection('number', ungroup(text));
    case 'percent':
      return validateCorrection('percent', ungroup(text.replace(/\s*%$/u, '')));
    case 'money':
      return { ok: false, reason: 'Enter an amount and a currency.' };
    case 'date':
    case 'string':
      return validateCorrection(type, draft.text);
  }
}

/** A draft holding the current value, so "Correct" starts from what is there. */
export function draftFor(type: FieldType, value: CanonicalValue | null): CorrectionDraft {
  if (type === 'money') {
    return typeof value === 'object' && value !== null
      ? { amount: value.amount, currency: value.currency ?? '' }
      : { amount: '', currency: 'USD' };
  }
  return { text: typeof value === 'string' ? value : '' };
}
