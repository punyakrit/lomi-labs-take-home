import type { CanonicalValue, FieldType, Value } from '@lomi/contracts';

/** Groups the integer part of a decimal string with commas, without converting it to a float. */
export function groupDecimal(decimal: string): string {
  const negative = decimal.startsWith('-');
  const [integer = '0', fraction] = decimal.replace(/^-/u, '').split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  return `${negative ? '-' : ''}${grouped}${fraction === undefined ? '' : `.${fraction}`}`;
}

/**
 * A canonical value as a reviewer reads it. Dates stay ISO (unambiguous when checking against a
 * document); amounts are grouped; money shows its currency code.
 */
export function formatValue(type: FieldType, value: CanonicalValue | null): string {
  if (value === null) return 'No value';
  if (typeof value !== 'string') {
    const amount = groupDecimal(value.amount);
    return value.currency === null ? amount : `${amount} ${value.currency}`;
  }
  switch (type) {
    case 'number':
      return groupDecimal(value);
    case 'percent':
      return `${value}%`;
    case 'date':
    case 'money':
    case 'string':
      return value;
  }
}

const GAP_REASONS: Readonly<Record<NonNullable<Value['gap']>['reason'], string>> = {
  not_found: 'Not stated in the document',
  quote_not_in_text: 'The quoted passage is not in the document',
  raw_not_in_quote: 'The value is not in the quoted passage',
  unparseable_value: 'The value could not be read as this type',
  missing_from_response: 'The model did not answer for this field',
};

export function gapReasonText(reason: NonNullable<Value['gap']>['reason']): string {
  return GAP_REASONS[reason];
}

const TYPE_LABELS: Readonly<Record<string, string>> = {
  invoice: 'Invoice',
  lease: 'Lease',
  market_report: 'Market report',
};

export function documentTypeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

const dateTime = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});

/** Timestamps in UTC, so every reviewer and every screenshot reads the same time. */
export function formatTimestamp(iso: string): string {
  return `${dateTime.format(new Date(iso))} UTC`;
}
