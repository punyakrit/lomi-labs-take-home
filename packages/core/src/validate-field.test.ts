import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { fieldsFor, type FieldDefinition } from './field-catalogue.ts';
import { validateExtraction, validateField, type ModelFieldOutput } from './validate-field.ts';

const fixtureText = (name: string) =>
  readFileSync(new URL(`../test-fixtures/${name}.txt`, import.meta.url), 'utf8');

const invoiceText = fixtureText('invoice-001.v1');
const leaseText = fixtureText('lease-excerpt-001');
const reportText = fixtureText('market-report-excerpt-001');

function field(documentType: Parameters<typeof fieldsFor>[0], key: string): FieldDefinition {
  const definition = fieldsFor(documentType).find((candidate) => candidate.key === key);
  if (!definition) throw new Error(`unknown field ${key}`);
  return definition;
}

const found = (raw: string, quote: string): ModelFieldOutput => ({
  status: 'found',
  raw,
  quote,
  note: null,
});

describe('validateField: found values', () => {
  it('accepts a verbatim quote and stores offsets into the original text', () => {
    const result = validateField(
      field('invoice', 'total_amount'),
      found('$5,230.29', 'Total Due: $5,230.29'),
      invoiceText,
    );
    expect(result).toMatchObject({
      kind: 'found',
      value: { amount: '5230.29', currency: 'USD' },
      raw: '$5,230.29',
      quoteOccurrences: 1,
    });
    if (result.kind !== 'found') throw new Error('unreachable');
    expect(invoiceText.slice(result.quoteStart, result.quoteEnd)).toBe('Total Due: $5,230.29');
    expect(result.quote).toBe('Total Due: $5,230.29');
  });

  it('accepts a quote that spans a line break in the parsed text and stores the original passage', () => {
    const result = validateField(
      field('lease', 'term_months'),
      found('twenty-four (24)', 'The initial term of this Lease shall be twenty-four (24) months'),
      leaseText,
    );
    expect(result).toMatchObject({ kind: 'found', value: '24' });
    if (result.kind !== 'found') throw new Error('unreachable');
    expect(result.quote).toBe('The initial term of this Lease shall be twenty-four (24)\nmonths');
  });

  it('normalises dates written in words', () => {
    const result = validateField(
      field('lease', 'lease_start'),
      found('March 1, 2025', 'commencing on March 1, 2025'),
      leaseText,
    );
    expect(result).toMatchObject({ kind: 'found', value: '2025-03-01' });
  });

  it('normalises percentages', () => {
    const result = validateField(
      field('market_report', 'vacancy_rate'),
      found('4.2%', 'The overall vacancy rate declined to 4.2%'),
      reportText,
    );
    expect(result).toMatchObject({ kind: 'found', value: '4.2' });
  });
});

describe('validateField: every gap reason', () => {
  it('missing_from_response when the model omitted the field', () => {
    expect(validateField(field('invoice', 'due_date'), undefined, invoiceText)).toMatchObject({
      kind: 'gap',
      reason: 'missing_from_response',
    });
  });

  it('not_found when the model reports the field absent, keeping its note', () => {
    const result = validateField(
      field('market_report', 'median_household_income'),
      {
        status: 'not_found',
        raw: null,
        quote: null,
        note: 'The report does not state household income.',
      },
      reportText,
    );
    expect(result).toEqual({
      kind: 'gap',
      fieldKey: 'median_household_income',
      fieldType: 'money',
      reason: 'not_found',
      detail: 'The report does not state household income.',
      rejectedQuote: null,
      rejectedRaw: null,
    });
  });

  it('quote_not_in_text when the quote is invented, keeping what the model claimed', () => {
    const result = validateField(
      field('market_report', 'median_household_income'),
      found('$78,400', 'Median household income: $78,400'),
      reportText,
    );
    expect(result).toMatchObject({
      kind: 'gap',
      reason: 'quote_not_in_text',
      rejectedQuote: 'Median household income: $78,400',
      rejectedRaw: '$78,400',
    });
  });

  it('quote_not_in_text when a found value has no quote', () => {
    expect(
      validateField(
        field('invoice', 'invoice_number'),
        { ...found('INV-2025-0847', ''), quote: null },
        invoiceText,
      ),
    ).toMatchObject({ kind: 'gap', reason: 'quote_not_in_text' });
  });

  it('raw_not_in_quote when the quote is real but the value comes from elsewhere', () => {
    const result = validateField(
      field('invoice', 'due_date'),
      found('2025-10-14', 'Issue Date: 2025-09-14'),
      invoiceText,
    );
    expect(result).toMatchObject({
      kind: 'gap',
      reason: 'raw_not_in_quote',
      rejectedRaw: '2025-10-14',
    });
  });

  it('raw_not_in_quote when a found value has no raw text', () => {
    expect(
      validateField(
        field('invoice', 'due_date'),
        { ...found('', 'Due Date: 2025-10-14'), raw: null },
        invoiceText,
      ),
    ).toMatchObject({ kind: 'gap', reason: 'raw_not_in_quote' });
  });

  it('unparseable_value when the raw text cannot be read as the field type', () => {
    const result = validateField(
      field('invoice', 'due_date'),
      found('Net 30', 'Payment Terms: Net 30'),
      invoiceText,
    );
    expect(result).toMatchObject({ kind: 'gap', reason: 'unparseable_value' });
    if (result.kind !== 'gap') throw new Error('unreachable');
    expect(result.detail).toMatch(/not a recognised date/i);
  });
});

describe('validateExtraction', () => {
  it('returns one result per catalogue field, in catalogue order, ignoring unknown keys', () => {
    const results = validateExtraction(
      'invoice',
      {
        invoice_number: found('INV-2025-0847', 'Invoice Number: INV-2025-0847'),
        issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
        due_date: found('2025-10-14', 'Due Date: 2025-10-14'),
        vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
        total_amount: found('$5,230.29', 'Total Due: $5,230.29'),
        unexpected_field: found('x', 'x'),
      },
      invoiceText,
    );
    expect(results.map((result) => [result.fieldKey, result.kind])).toEqual([
      ['invoice_number', 'found'],
      ['issue_date', 'found'],
      ['due_date', 'found'],
      ['vendor_name', 'found'],
      ['total_amount', 'found'],
    ]);
  });

  it('turns a field the model left out into a gap rather than dropping it', () => {
    const results = validateExtraction('lease', {}, leaseText);
    expect(results).toHaveLength(5);
    expect(
      results.every((result) => result.kind === 'gap' && result.reason === 'missing_from_response'),
    ).toBe(true);
  });
});
