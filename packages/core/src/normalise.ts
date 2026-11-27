import type { FieldType } from './field-catalogue.ts';

/** Canonical money: a decimal string without grouping, and an ISO currency code when one is written. */
export interface MoneyValue {
  readonly amount: string;
  readonly currency: string | null;
}

/**
 * Canonical value of a field. `string`, `date` (ISO yyyy-mm-dd), `number` and `percent` (decimal
 * strings, avoiding binary floating point) are strings; `money` is a MoneyValue.
 */
export type CanonicalValue = string | MoneyValue;

export type NormaliseResult =
  | { readonly ok: true; readonly value: CanonicalValue }
  | { readonly ok: false; readonly reason: string };

const fail = (reason: string): NormaliseResult => ({ ok: false, reason });
const succeed = (value: CanonicalValue): NormaliseResult => ({ ok: true, value });

/**
 * Turns the value as written in the document into its canonical form. Deterministic, and strict:
 * anything ambiguous is rejected (and becomes a gap) rather than guessed.
 */
export function normaliseValue(type: FieldType, raw: string): NormaliseResult {
  switch (type) {
    case 'string':
      return normaliseString(raw);
    case 'date':
      return normaliseDate(raw);
    case 'money':
      return normaliseMoney(raw);
    case 'number':
      return normaliseNumber(raw);
    case 'percent':
      return normalisePercent(raw);
  }
}

export function canonicalEquals(a: CanonicalValue, b: CanonicalValue): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  return a.amount === b.amount && a.currency === b.currency;
}

function normaliseString(raw: string): NormaliseResult {
  const value = raw.replace(/\s+/gu, ' ').trim();
  return value === '' ? fail('The value is empty.') : succeed(value);
}

// ---------------------------------------------------------------------------------------------
// Decimals

/**
 * A decimal with optional sign, comma thousands separators (groups of exactly three) and a dot
 * as the decimal separator. Comma-decimal notation is not accepted, to avoid misreading
 * "1,000" as one.
 */
const UNSIGNED_DECIMAL = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const DECIMAL = `-?${UNSIGNED_DECIMAL}`;

/** A token must not continue a word, a number or a hyphenated code such as "SD-400". */
const NOT_AFTER = String.raw`(?<![\p{L}\p{N}.,\-])`;
const NOT_BEFORE = String.raw`(?![\p{L}\p{N}]|[.,]\d)`;

/** Canonical decimal string: no grouping, no leading zeros, no trailing fractional zeros. */
export function canonicalDecimal(written: string): string {
  const negative = written.startsWith('-');
  const digits = written.replace(/^-/u, '').replaceAll(',', '');
  const [integerPart = '0', fractionPart = ''] = digits.split('.');
  const integer = integerPart.replace(/^0+(?=\d)/u, '');
  const fraction = fractionPart.replace(/0+$/u, '');
  const magnitude = fraction === '' ? integer : `${integer}.${fraction}`;
  return negative && /[1-9]/u.test(magnitude) ? `-${magnitude}` : magnitude;
}

/**
 * Numeric tokens not glued to letters or other digits ("SD-400" and "EC-220" are not numbers here).
 */
function numericTokens(text: string): string[] {
  const pattern = new RegExp(`${NOT_AFTER}${DECIMAL}${NOT_BEFORE}`, 'gu');
  return [...text.matchAll(pattern)].map((match) => match[0]);
}

function normaliseNumber(raw: string): NormaliseResult {
  const tokens = numericTokens(raw);
  if (tokens.length === 0) return fail(`No number written with digits in "${raw}".`);
  if (tokens.length > 1) return fail(`More than one number in "${raw}".`);
  return succeed(canonicalDecimal(tokens[0] ?? ''));
}

function normalisePercent(raw: string): NormaliseResult {
  const pattern = new RegExp(
    String.raw`${NOT_AFTER}(${DECIMAL})\s*(?:%|percent\b|per\s+cent\b)`,
    'giu',
  );
  const matches = [...raw.matchAll(pattern)];
  if (matches.length === 0) {
    return fail(`No percentage in "${raw}": a percent sign or the word "percent" is required.`);
  }
  if (matches.length > 1) return fail(`More than one percentage in "${raw}".`);
  return succeed(canonicalDecimal(matches[0]?.[1] ?? ''));
}

// ---------------------------------------------------------------------------------------------
// Money

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
const CURRENCY_CODES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'INR'] as const;

function normaliseMoney(raw: string): NormaliseResult {
  const symbol = String.raw`[$€£]`;
  const code = `(?:${CURRENCY_CODES.join('|')})`;
  const pattern = new RegExp(
    String.raw`${NOT_AFTER}(?<sign>-)?(?:(?<prefix>${symbol}|${code}\s?))?(?<amount>${UNSIGNED_DECIMAL})(?:\s?(?<suffix>${code}))?${NOT_BEFORE}`,
    'gu',
  );
  const matches = [...raw.matchAll(pattern)];
  if (matches.length === 0) return fail(`No amount in "${raw}".`);
  if (matches.length > 1) return fail(`More than one amount in "${raw}".`);
  const groups = matches[0]?.groups ?? {};
  const prefix = groups.prefix?.trim();
  const suffix = groups.suffix;
  if (prefix !== undefined && suffix !== undefined) {
    return fail(`Malformed amount "${raw}": currency written twice.`);
  }
  const marker = prefix ?? suffix;
  const currency = marker === undefined ? null : (CURRENCY_SYMBOLS[marker] ?? marker);
  const amount = canonicalDecimal(`${groups.sign ?? ''}${groups.amount ?? ''}`);
  return succeed({ amount, currency });
}

// ---------------------------------------------------------------------------------------------
// Dates

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const ISO_DATE = /^(?<year>\d{4})[-/](?<month>\d{1,2})[-/](?<day>\d{1,2})$/u;
const MONTH_DAY_YEAR =
  /^(?<monthName>[A-Za-z]+)\.?\s+(?<day>\d{1,2})(?:st|nd|rd|th)?,?\s+(?<year>\d{4})$/u;
const DAY_MONTH_YEAR =
  /^(?<day>\d{1,2})(?:st|nd|rd|th)?\s+(?<monthName>[A-Za-z]+)\.?,?\s+(?<year>\d{4})$/u;
const AMBIGUOUS_NUMERIC = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/u;

function normaliseDate(raw: string): NormaliseResult {
  const text = raw.replace(/\s+/gu, ' ').trim().replace(/[.,]$/u, '');
  if (AMBIGUOUS_NUMERIC.test(text)) {
    return fail(`Ambiguous date "${raw}": the day and month order cannot be known.`);
  }
  const iso = ISO_DATE.exec(text)?.groups;
  if (iso) return buildDate(raw, Number(iso.year), Number(iso.month), Number(iso.day));
  const named = (MONTH_DAY_YEAR.exec(text) ?? DAY_MONTH_YEAR.exec(text))?.groups;
  if (named) {
    const month = MONTHS[(named.monthName ?? '').toLowerCase()];
    if (month === undefined) return fail(`"${raw}" is not a recognised date.`);
    return buildDate(raw, Number(named.year), month, Number(named.day));
  }
  return fail(`"${raw}" is not a recognised date.`);
}

function buildDate(raw: string, year: number, month: number, day: number): NormaliseResult {
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    month >= 1 &&
    month <= 12 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  if (!valid) return fail(`"${raw}" is not a real date.`);
  const pad = (value: number, width: number) => String(value).padStart(width, '0');
  return succeed(`${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`);
}
