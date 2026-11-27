/** @vitest-environment jsdom */
import type { Value } from '@lomi/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeGap, makeReview, makeValue } from '../testing/fixtures.ts';
import { fakeApi, renderWithProviders } from '../testing/render.tsx';
import type { CorrectionState } from './correction-form.tsx';
import { ValueItem } from './value-item.tsx';

afterEach(() => {
  vi.unstubAllGlobals();
});

const documentId = '0193a000-0000-7000-8000-00000000d0c1';

function Row({ value, readOnly = false }: { value: Value; readOnly?: boolean }) {
  const [correction, setCorrection] = useState<CorrectionState | undefined>(undefined);
  return (
    <ol>
      <ValueItem
        value={value}
        documentId={documentId}
        versionNumber={2}
        readOnly={readOnly}
        selected={false}
        onSelect={() => undefined}
        correction={correction}
        onCorrectionChange={setCorrection}
      />
    </ol>
  );
}

const changed = makeValue({
  field: 'total_amount',
  type: 'money',
  label: 'Total amount',
  value: { amount: '6126.45', currency: 'USD' },
  effectiveValue: { amount: '6126.45', currency: 'USD' },
  raw: '$6,126.45',
  evidence: { quote: 'Total Due: $6,126.45', start: 10, end: 30, occurrences: 1 },
  comparison: 'changed',
  previous: {
    versionNumber: 1,
    value: { amount: '5230.29', currency: 'USD' },
    raw: '$5,230.29',
    quote: 'Total Due: $5,230.29',
    gapReason: null,
    review: makeReview({ action: 'approve' }),
  },
});

const reviewedBody = (value: Value) => ({
  ...value,
  documentId,
  versionNumber: 2,
  isCurrent: true,
});

describe('ValueItem states', () => {
  it('shows a changed value beside the previous value and its review', () => {
    renderWithProviders(<Row value={changed} />);
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Changed')).toBeInTheDocument();
    expect(within(row).getByText('6,126.45 USD')).toBeInTheDocument();
    expect(within(row).getByText('Version 1')).toBeInTheDocument();
    expect(within(row).getByText('5,230.29 USD')).toBeInTheDocument();
    expect(within(row).getByText('Approved')).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: /Total Due: \$6,126\.45/u }),
    ).toBeInTheDocument();
    expect(row).toHaveAttribute('data-attention', 'changed');
  });

  it('keeps a gap visible with its reason, the model note and the rejected quote', () => {
    renderWithProviders(
      <Row
        value={makeGap({
          gap: {
            reason: 'quote_not_in_text',
            detail: 'The quoted passage does not appear in the document text.',
            rejectedQuote: 'Median household income: $78,400',
            rejectedRaw: '$78,400',
          },
        })}
      />,
    );
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Gap')).toBeInTheDocument();
    expect(within(row).getByText('The quoted passage is not in the document')).toBeInTheDocument();
    expect(within(row).getByText('“Median household income: $78,400”')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Confirm not stated' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Enter value' })).toBeInTheDocument();
  });

  it('shows a correction as the effective value with the original extraction beside it', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Row
        value={makeValue({
          label: 'Vendor name',
          value: 'MERIDIAN OFFICE SUPPLIES LLC',
          effectiveValue: 'Meridian Office Supplies LLC',
          review: {
            state: 'corrected',
            current: makeReview({
              action: 'correct',
              correctedValue: 'Meridian Office Supplies LLC',
              note: 'casing',
            }),
          },
        })}
      />,
    );
    expect(screen.getByText('Meridian Office Supplies LLC')).toBeInTheDocument();
    expect(screen.getByText('MERIDIAN OFFICE SUPPLIES LLC')).toBeInTheDocument();
    expect(screen.getByText('Note: casing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Change decision on/u }));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  it('labels a value supplied for a gap as reviewer-supplied, with no passage behind it', () => {
    renderWithProviders(
      <Row
        value={makeGap({
          effectiveValue: { amount: '78400', currency: 'USD' },
          review: {
            state: 'corrected',
            current: makeReview({
              action: 'correct',
              correctedValue: { amount: '78400', currency: 'USD' },
            }),
          },
        })}
      />,
    );
    expect(screen.getByText('78,400 USD')).toBeInTheDocument();
    expect(
      screen.getByText('Supplied by a reviewer: no passage in the document states it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Extracted value/u)).not.toBeInTheDocument();
  });

  it('does not repeat a model note that only restates the gap reason', () => {
    renderWithProviders(
      <Row
        value={makeGap({
          gap: {
            reason: 'not_found',
            detail: 'Not stated in the document.',
            rejectedQuote: null,
            rejectedRaw: null,
          },
        })}
      />,
    );
    expect(screen.getAllByText(/Not stated in the document/u)).toHaveLength(1);
  });

  it('marks a carried-over value as such and says why it carried', () => {
    renderWithProviders(
      <Row
        value={makeValue({
          comparison: 'unchanged',
          review: { state: 'carried_over', current: makeReview({ origin: 'carried_over' }) },
          previous: {
            versionNumber: 1,
            value: 'INV-2025-0847',
            raw: 'INV-2025-0847',
            quote: 'Invoice Number: INV-2025-0847',
            gapReason: null,
            review: makeReview(),
          },
        })}
      />,
    );
    expect(screen.getByText('Carried over')).toBeInTheDocument();
    expect(
      screen.getByText('Approved in version 1; the value and its passage are unchanged.'),
    ).toBeInTheDocument();
  });

  it('has no actions on a read-only version', () => {
    renderWithProviders(<Row value={changed} readOnly />);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Correct' })).not.toBeInTheDocument();
  });
});

describe('ValueItem review actions', () => {
  it('approves with the sequence of the review it shows', async () => {
    const user = userEvent.setup();
    const approved = makeValue({
      ...changed,
      review: { state: 'approved', current: makeReview({ sequence: 8 }) },
    });
    const { calls } = fakeApi([
      {
        method: 'POST',
        path: `/values/${changed.id}/review`,
        status: 201,
        body: reviewedBody(approved),
      },
    ]);
    renderWithProviders(<Row value={changed} />);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(calls[0]?.body).toEqual({ action: 'approve', expectedSequence: null });
  });

  it('on REVIEW_CONFLICT explains what changed and keeps the typed correction', async () => {
    const user = userEvent.setup();
    const now = {
      ...changed,
      review: {
        state: 'approved' as const,
        current: makeReview({ sequence: 7, action: 'approve' }),
      },
    };
    const { calls } = fakeApi([
      {
        method: 'POST',
        path: `/values/${changed.id}/review`,
        status: 409,
        body: {
          type: '/problems/review-conflict',
          title: 'Review conflict',
          status: 409,
          code: 'REVIEW_CONFLICT',
          detail: 'The value was reviewed since the state you sent.',
          value: reviewedBody(now),
        },
      },
    ]);
    renderWithProviders(<Row value={changed} />);
    await user.click(screen.getByRole('button', { name: 'Correct' }));
    const amount = screen.getByLabelText('Amount');
    await user.clear(amount);
    await user.type(amount, '6,200.00');
    await user.click(screen.getByRole('button', { name: 'Save correction' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone else reviewed this value while you were deciding.');
    expect(alert).toHaveTextContent(
      'Your correction was not saved. Your correction is kept below.',
    );
    expect(screen.getByLabelText('Amount')).toHaveValue('6,200.00');
    expect(calls[0]?.body).toMatchObject({ action: 'correct', expectedSequence: null });
  });

  it('on VERSION_NOT_CURRENT says so and keeps the typed correction', async () => {
    const user = userEvent.setup();
    fakeApi([
      {
        method: 'POST',
        path: `/values/${changed.id}/review`,
        status: 409,
        body: {
          type: '/problems/version-not-current',
          title: 'Version not current',
          status: 409,
          code: 'VERSION_NOT_CURRENT',
          detail:
            'This value belongs to version 2; only values of the current version 3 can be reviewed.',
        },
      },
      { path: `/documents/${documentId}`, body: {} },
    ]);
    renderWithProviders(<Row value={changed} />);
    await user.click(screen.getByRole('button', { name: 'Correct' }));
    await user.clear(screen.getByLabelText('Amount'));
    await user.type(screen.getByLabelText('Amount'), '7000');
    await user.click(screen.getByRole('button', { name: 'Save correction' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('only values of the current version 3 can be reviewed');
    expect(alert).toHaveTextContent('Your correction is kept below.');
    expect(screen.getByLabelText('Amount')).toHaveValue('7000');
  });
});
