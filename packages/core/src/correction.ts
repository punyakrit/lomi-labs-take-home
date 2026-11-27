import type { FieldType } from './field-catalogue.ts';
import { canonicalDecimal, type CanonicalValue, type NormaliseResult } from './normalise.ts';

/** Longest corrected text value accepted. */
export const MAX_CORRECTION_LENGTH = 1000;

const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/u;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const CURRENCY_CODE = /^[A-Z]{3}$/u;

const fail = (reason: string): NormaliseResult => ({ ok: false, reason });
const succeed = (value: CanonicalValue): NormaliseResult => ({ ok: true, value });

/**
 * Validates a reviewer's corrected value against the field type (ADR 0007). A correction is
 * given in canonical form, not as written in a document: ISO dates, plain decimal strings and
 * `{ amount, currency }` for money. It is returned in canonical form, so it compares equal to an
 * extracted value with the same meaning.
 */
export function validateCorrection(type: FieldType, value: CanonicalValue): NormaliseResult {
  if (type === 'money') return validateMoney(value);
  if (typeof value !== 'string') return fail(`A ${type} correction must be text, not an amount.`);
  switch (type) {
    case 'string':
      return validateString(value);
    case 'date':
      return validateDate(value);
    case 'number':
    case 'percent':
      return validateDecimal(value);
  }
}

function validateString(value: string): NormaliseResult {
  const text = value.replace(/\s+/gu, ' ').trim();
  if (text === '') return fail('The value is empty.');
  if (text.length > MAX_CORRECTION_LENGTH) {
    return fail(`The value is longer than ${String(MAX_CORRECTION_LENGTH)} characters.`);
  }
  return succeed(text);
}

function validateDecimal(value: string): NormaliseResult {
  return PLAIN_DECIMAL.test(value)
    ? succeed(canonicalDecimal(value))
    : fail(`"${value}" is not a decimal number such as 1234.5 (no grouping, symbols or units).`);
}

function validateDate(value: string): NormaliseResult {
  const match = ISO_DATE.exec(value);
  if (match === null) return fail(`"${value}" is not a date in yyyy-mm-dd form.`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? succeed(value) : fail(`"${value}" is not a real date.`);
}

function validateMoney(value: CanonicalValue): NormaliseResult {
  if (typeof value === 'string') {
    return fail('A money correction must be an amount and a currency, not text.');
  }
  if (!PLAIN_DECIMAL.test(value.amount)) {
    return fail(
      `"${value.amount}" is not a decimal amount such as 1234.5 (no grouping or symbols).`,
    );
  }
  if (value.currency !== null && !CURRENCY_CODE.test(value.currency)) {
    return fail(`"${value.currency}" is not a three-letter ISO currency code such as USD.`);
  }
  return succeed({ amount: canonicalDecimal(value.amount), currency: value.currency });
}
