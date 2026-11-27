import { readFileSync } from 'node:fs';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { decideCarryOver, type BaselineValue } from './carry-over.ts';
import {
  validateExtraction,
  type FoundField,
  type ModelFieldOutput,
  type ValidatedField,
} from './validate-field.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`../test-fixtures/${name}`, import.meta.url), 'utf8');

const found = (raw: string, quote: string): ModelFieldOutput => ({
  status: 'found',
  raw,
  quote,
  note: null,
});
const notFound: ModelFieldOutput = { status: 'not_found', raw: null, quote: null, note: 'absent' };

/** Turns a validated extraction into the baseline the database would load for it. */
function asBaseline(
  fields: readonly ValidatedField[],
  reviewed: Readonly<Record<string, string>> = {},
): BaselineValue[] {
  return fields.map((field) => ({
    id: `value-${field.fieldKey}`,
    fieldKey: field.fieldKey,
    found: field.kind === 'found' ? { value: field.value, quote: field.quote } : null,
    effectiveReviewId: reviewed[field.fieldKey] ?? null,
  }));
}

const byField = (decisions: ReturnType<typeof decideCarryOver>) =>
  Object.fromEntries(decisions.map((decision) => [decision.fieldKey, decision]));

describe('decideCarryOver on the fixture invoice v1 and v2 (parsed text)', () => {
  const v1Text = fixture('invoice-001.v1.txt');
  const v2Text = fixture('invoice-001.v2.txt');

  const v1 = validateExtraction(
    'invoice',
    {
      invoice_number: found('INV-2025-0847', 'Invoice Number: INV-2025-0847'),
      issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
      due_date: found('2025-10-14', 'Due Date: 2025-10-14'),
      vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
      total_amount: found('$5,230.29', 'Total Due: $5,230.29'),
    },
    v1Text,
  );
  const v2 = validateExtraction(
    'invoice',
    {
      invoice_number: found('INV-2025-0847', 'Invoice Number: INV-2025-0847'),
      issue_date: found('2025-09-14', 'Issue Date: 2025-09-14'),
      due_date: found('2025-11-13', 'Due Date: 2025-11-13'),
      vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC'),
      total_amount: found('$6,126.45', 'Total Due: $6,126.45'),
    },
    v2Text,
  );

  it('validates every value of both versions (the test inputs are sound)', () => {
    expect(v1.map((field) => field.kind)).toEqual(Array(5).fill('found'));
    expect(v2.map((field) => field.kind)).toEqual(Array(5).fill('found'));
  });

  it('marks exactly due_date and total_amount changed and carries the other three reviews', () => {
    const reviewed = {
      invoice_number: 'review-1',
      issue_date: 'review-2',
      due_date: 'review-3',
      vendor_name: 'review-4',
      total_amount: 'review-5',
    };
    const decisions = decideCarryOver({
      current: v2,
      baseline: asBaseline(v1, reviewed),
      text: v2Text,
    });

    expect(decisions).toEqual([
      {
        fieldKey: 'invoice_number',
        comparison: 'unchanged',
        previousValueId: 'value-invoice_number',
        carryReviewId: 'review-1',
      },
      {
        fieldKey: 'issue_date',
        comparison: 'unchanged',
        previousValueId: 'value-issue_date',
        carryReviewId: 'review-2',
      },
      {
        fieldKey: 'due_date',
        comparison: 'changed',
        previousValueId: 'value-due_date',
        carryReviewId: null,
      },
      {
        fieldKey: 'vendor_name',
        comparison: 'unchanged',
        previousValueId: 'value-vendor_name',
        carryReviewId: 'review-4',
      },
      {
        fieldKey: 'total_amount',
        comparison: 'changed',
        previousValueId: 'value-total_amount',
        carryReviewId: null,
      },
    ]);
  });

  it('carries nothing for unchanged values that were never reviewed, but still links them', () => {
    const decisions = byField(
      decideCarryOver({ current: v2, baseline: asBaseline(v1), text: v2Text }),
    );
    expect(decisions.invoice_number).toEqual({
      fieldKey: 'invoice_number',
      comparison: 'unchanged',
      previousValueId: 'value-invoice_number',
      carryReviewId: null,
    });
  });

  it('carries a v1 review to v2 when the model quotes the same evidence differently', () => {
    const v2Shorter = validateExtraction(
      'invoice',
      {
        invoice_number: found('INV-2025-0847', 'INV-2025-0847'),
        issue_date: found('2025-09-14', 'Issue Date: 2025-09-14\nDue'),
        due_date: found('2025-11-13', 'Due Date: 2025-11-13'),
        vendor_name: found('MERIDIAN OFFICE SUPPLIES LLC', 'MERIDIAN OFFICE SUPPLIES LLC\n482'),
        total_amount: found('$6,126.45', '$6,126.45'),
      },
      v2Text,
    );
    const decisions = byField(
      decideCarryOver({
        current: v2Shorter,
        baseline: asBaseline(v1, { invoice_number: 'r1', issue_date: 'r2', vendor_name: 'r3' }),
        text: v2Text,
      }),
    );
    expect(decisions.invoice_number?.carryReviewId).toBe('r1');
    expect(decisions.issue_date?.carryReviewId).toBe('r2');
    expect(decisions.vendor_name?.carryReviewId).toBe('r3');
  });

  it('treats every value as new when there is no baseline', () => {
    const decisions = decideCarryOver({ current: v1, baseline: null, text: v1Text });
    expect(decisions.map((decision) => decision.comparison)).toEqual(Array(5).fill('new'));
    expect(decisions.every((d) => d.previousValueId === null && d.carryReviewId === null)).toBe(
      true,
    );
  });
});

describe('decideCarryOver rules', () => {
  const text = 'Invoice Number: A-1\nTotal Due: $10.00\n';
  const current = validateExtraction(
    'invoice',
    {
      invoice_number: found('A-1', 'Invoice Number: A-1'),
      total_amount: found('$10.00', 'Total Due: $10.00'),
    },
    text,
  );
  const baselineFor = (overrides: Partial<Record<string, BaselineValue['found']>>) =>
    current.map((field) => ({
      id: `prev-${field.fieldKey}`,
      fieldKey: field.fieldKey,
      found:
        field.fieldKey in overrides
          ? (overrides[field.fieldKey] ?? null)
          : field.kind === 'found'
            ? { value: field.value, quote: field.quote }
            : null,
      effectiveReviewId: `review-${field.fieldKey}`,
    }));

  it('never carries over a gap, on either side, and calls it not comparable', () => {
    // Current side: issue_date, due_date and vendor_name are missing from the response.
    const decisions = byField(decideCarryOver({ current, baseline: baselineFor({}), text }));
    for (const key of ['issue_date', 'due_date', 'vendor_name']) {
      expect(decisions[key]).toEqual({
        fieldKey: key,
        comparison: 'not_comparable',
        previousValueId: `prev-${key}`,
        carryReviewId: null,
      });
    }
    // Baseline side: a reviewed gap on the previous version, found now.
    const gapBefore = byField(
      decideCarryOver({ current, baseline: baselineFor({ invoice_number: null }), text }),
    );
    expect(gapBefore.invoice_number).toMatchObject({
      comparison: 'not_comparable',
      carryReviewId: null,
    });
  });

  it('marks a value changed when it is equal but its old evidence is gone', () => {
    const decisions = byField(
      decideCarryOver({
        current,
        baseline: baselineFor({ invoice_number: { value: 'A-1', quote: 'Invoice No. A-1' } }),
        text,
      }),
    );
    expect(decisions.invoice_number).toMatchObject({ comparison: 'changed', carryReviewId: null });
  });

  it('marks a value changed when its old evidence is present but the value differs', () => {
    const decisions = byField(
      decideCarryOver({
        current,
        baseline: baselineFor({
          total_amount: { value: { amount: '10', currency: null }, quote: 'Total Due: $10.00' },
        }),
        text,
      }),
    );
    expect(decisions.total_amount).toMatchObject({ comparison: 'changed', carryReviewId: null });
  });

  it('compares canonical values, not the way they were written', () => {
    const reflowed = 'Invoice Number: A-1\nTotal Due: $10.0\n(previously Total Due: $10.00)';
    const now = validateExtraction(
      'invoice',
      { total_amount: found('$10.0', 'Total Due: $10.0') },
      reflowed,
    );
    const decisions = byField(
      decideCarryOver({ current: now, baseline: baselineFor({}), text: reflowed }),
    );
    expect(decisions.total_amount).toMatchObject({
      comparison: 'unchanged',
      carryReviewId: 'review-total_amount',
    });
  });

  it('treats a field the baseline does not have as new', () => {
    const decisions = byField(
      decideCarryOver({
        current,
        baseline: baselineFor({}).filter((value) => value.fieldKey !== 'total_amount'),
        text,
      }),
    );
    expect(decisions.total_amount).toEqual({
      fieldKey: 'total_amount',
      comparison: 'new',
      previousValueId: null,
      carryReviewId: null,
    });
  });

  it('rejects a baseline with two values for one field', () => {
    const baseline = baselineFor({});
    expect(() => decideCarryOver({ current, baseline: [...baseline, ...baseline], text })).toThrow(
      /more than one baseline value/u,
    );
  });

  it('ignores a not-found model output on the current side (gap)', () => {
    const now = validateExtraction('invoice', { invoice_number: notFound }, text);
    const decisions = byField(decideCarryOver({ current: now, baseline: baselineFor({}), text }));
    expect(decisions.invoice_number?.comparison).toBe('not_comparable');
  });
});

// -------------------------------------------------------------------------------------------
// Properties

/** Text that cannot contain the evidence lines by accident (no digits, no colons). */
const filler = fc.array(fc.stringMatching(/^[A-Za-z ,.()]{0,40}$/u), { maxLength: 6 });
/** A whitespace run: what a different PDF layout or column reflow produces. */
const whitespaceRun = fc.stringMatching(/^[ \t\n\r\u00a0]{1,4}$/u);

const evidence = [
  { key: 'invoice_number', raw: 'INV-2025-0847', quote: 'Invoice Number: INV-2025-0847' },
  { key: 'issue_date', raw: '2025-09-14', quote: 'Issue Date: 2025-09-14' },
  {
    key: 'vendor_name',
    raw: 'MERIDIAN OFFICE SUPPLIES LLC',
    quote: 'MERIDIAN OFFICE SUPPLIES LLC',
  },
  { key: 'total_amount', raw: '$5,230.29', quote: 'Total Due: $5,230.29' },
] as const;

const baselineText = evidence.map((line) => line.quote).join('\n');
const baselineFields = validateExtraction(
  'invoice',
  Object.fromEntries(evidence.map((line) => [line.key, found(line.raw, line.quote)])),
  baselineText,
);
const reviewIds: Readonly<Record<string, string>> = {
  invoice_number: 'r-number',
  issue_date: 'r-date',
  vendor_name: 'r-vendor',
  total_amount: 'r-total',
};
const baseline = asBaseline(baselineFields, reviewIds);

/** Replaces every space in a line with an arbitrary whitespace run (reflow). */
function reflow(line: string, runs: readonly string[]): string {
  let index = 0;
  return line.replaceAll(' ', () => runs[index++ % runs.length] ?? ' ');
}

describe('carry-over properties', () => {
  it('survives text inserted, removed or reflowed around unchanged evidence', () => {
    fc.assert(
      fc.property(
        fc.array(filler, { minLength: evidence.length + 1, maxLength: evidence.length + 1 }),
        fc.array(whitespaceRun, { minLength: 1, maxLength: 8 }),
        fc.shuffledSubarray([...evidence], { minLength: evidence.length }),
        (gaps, runs, order) => {
          // New text: the evidence lines in any order, reflowed, with arbitrary text between.
          const parts: string[] = [];
          order.forEach((line, index) => {
            parts.push(...(gaps[index] ?? []), reflow(line.quote, runs));
          });
          parts.push(...(gaps[order.length] ?? []));
          const text = parts.join('\n');

          const current = validateExtraction(
            'invoice',
            Object.fromEntries(evidence.map((line) => [line.key, found(line.raw, line.quote)])),
            text,
          );
          const decisions = byField(decideCarryOver({ current, baseline, text }));
          for (const line of evidence) {
            expect(decisions[line.key]?.comparison).toBe('unchanged');
            expect(decisions[line.key]?.carryReviewId).toBe(reviewIds[line.key]);
          }
        },
      ),
    );
  });

  it('tolerates the model choosing a different but equivalent quote', () => {
    fc.assert(
      fc.property(fc.constantFrom(...evidence), fc.nat(), fc.nat(), (line, cutStart, cutEnd) => {
        // Any passage of the evidence line that still contains the raw value.
        const at = line.quote.indexOf(line.raw);
        const start = at === 0 ? 0 : cutStart % (at + 1);
        const tail = line.quote.length - (at + line.raw.length);
        const end = line.quote.length - (tail === 0 ? 0 : cutEnd % (tail + 1));
        const quote = line.quote.slice(start, end);

        const current = validateExtraction(
          'invoice',
          { [line.key]: found(line.raw, quote) },
          baselineText,
        ) as FoundField[];
        const decision = byField(decideCarryOver({ current, baseline, text: baselineText }))[
          line.key
        ];
        expect(decision?.comparison).toBe('unchanged');
        expect(decision?.carryReviewId).not.toBeNull();
      }),
    );
  });

  it('never carries a review once the old evidence is gone from the new text', () => {
    fc.assert(
      fc.property(fc.constantFrom(...evidence), filler, (removed, padding) => {
        // The removed line is replaced by the same value under another label.
        const text = [
          ...padding,
          ...evidence.map((line) => (line === removed ? `Other: ${line.raw}` : line.quote)),
        ].join('\n');
        const current = validateExtraction(
          'invoice',
          Object.fromEntries(
            evidence.map((line) => [
              line.key,
              line === removed
                ? found(line.raw, `Other: ${line.raw}`)
                : found(line.raw, line.quote),
            ]),
          ),
          text,
        );
        const decision = byField(decideCarryOver({ current, baseline, text }))[removed.key];
        // The vendor line is the bare value, so its old quote is still inside "Other: …".
        const expected = removed.quote === removed.raw ? 'unchanged' : 'changed';
        expect(decision?.comparison).toBe(expected);
      }),
    );
  });
});
