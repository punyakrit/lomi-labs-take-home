/** @vitest-environment jsdom */
import type { DocumentDetail, VersionDetail } from '@lomi/contracts';
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeDocument, makeGap, makeReview, makeValue, makeVersion } from '../testing/fixtures.ts';
import { fakeApi } from '../testing/render.tsx';
import { DocumentView } from './document-view.tsx';
import { makeQueryClient, Providers } from './providers.tsx';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const id = '0193a000-0000-7000-8000-00000000d0c1';

const values = [
  makeValue({
    field: 'invoice_number',
    label: 'Invoice number',
    comparison: 'unchanged',
    review: { state: 'carried_over', current: makeReview({ origin: 'carried_over' }) },
  }),
  makeValue({
    field: 'issue_date',
    label: 'Issue date',
    type: 'date',
    value: '2025-09-14',
    effectiveValue: '2025-09-14',
  }),
  makeValue({
    field: 'due_date',
    label: 'Due date',
    type: 'date',
    value: '2025-11-13',
    effectiveValue: '2025-11-13',
    comparison: 'changed',
  }),
  makeValue({
    field: 'vendor_name',
    label: 'Vendor name',
    review: { state: 'approved', current: makeReview() },
  }),
  makeGap({ field: 'total_amount', label: 'Total amount' }),
];

function documentAt(current: number): DocumentDetail {
  const base = makeDocument();
  return {
    ...base,
    currentVersion: { ...base.currentVersion, number: current },
    versions: Array.from({ length: current }, (_, index) => ({
      ...base.versions[0]!, // eslint-disable-line @typescript-eslint/no-non-null-assertion -- the fixture has one version
      id: `0193a000-0000-7000-8000-${String(900 + current - index).padStart(12, '0')}`,
      number: current - index,
    })),
  };
}

const version = (number: number, overrides: Partial<VersionDetail> = {}): VersionDetail =>
  makeVersion({ documentId: id, number, values, ...overrides });

function renderView() {
  const client = makeQueryClient();
  render(
    <Providers client={client}>
      <DocumentView documentId={id} requestedVersion={null} />
    </Providers>,
  );
  return client;
}

describe('DocumentView', () => {
  it('leads with the summary and lists values by attention: changed, pending, gaps, then decided', async () => {
    fakeApi([
      { path: `/documents/${id}`, body: documentAt(1) },
      { path: `/documents/${id}/versions/1`, body: version(1) },
    ]);
    renderView();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: '3 need review, including 1 changed and 1 gap',
      }),
    ).toBeInTheDocument();
    const list = screen.getByRole('list');
    expect(
      within(list)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['Due date', 'Issue date', 'Total amount', 'Vendor name', 'Invoice number']);
  });

  it('keeps showing the version it opened when a newer one arrives, and says so', async () => {
    const routes = [
      { path: `/documents/${id}`, body: documentAt(1) as unknown },
      { path: `/documents/${id}/versions/1`, body: version(1) },
      { path: `/documents/${id}/versions/2`, body: version(2) },
    ];
    fakeApi(routes);
    const client = renderView();
    expect(await screen.findAllByRole('button', { name: 'Approve' })).not.toHaveLength(0);

    routes[0] = { path: `/documents/${id}`, body: documentAt(2) };
    fakeApi(routes);
    await client.invalidateQueries();

    expect(
      await screen.findByText(/Version 2 was uploaded\. This page still shows version 1/u),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show version 2' })).toBeInTheDocument();
  });

  it('explains a failed extraction and offers a retry on the current version', async () => {
    const failedRun = {
      ...makeVersion().run!, // eslint-disable-line @typescript-eslint/no-non-null-assertion -- the fixture has a run
      status: 'failed' as const,
      retryable: true,
      failure: { code: 'pdf_unreadable', message: 'The file could not be read as a PDF.' },
    };
    fakeApi([
      { path: `/documents/${id}`, body: { ...documentAt(1), status: 'failed' } },
      {
        path: `/documents/${id}/versions/1`,
        body: version(1, { status: 'failed', values: [], run: failedRun, text: null }),
      },
    ]);
    renderView();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Extraction failed' }),
    ).toBeInTheDocument();
    expect(screen.getByText('The file could not be read as a PDF.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry extraction' })).toBeInTheDocument();
  });

  it('says when a document does not exist', async () => {
    fakeApi([
      {
        path: `/documents/${id}`,
        status: 404,
        body: { type: '/problems/not-found', title: 'Not found', status: 404, code: 'NOT_FOUND' },
      },
    ]);
    renderView();
    expect(await screen.findByText('This document does not exist.')).toBeInTheDocument();
  });
});
