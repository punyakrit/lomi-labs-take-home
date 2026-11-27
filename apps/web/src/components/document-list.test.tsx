/** @vitest-environment jsdom */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeDocument, makeSummary } from '../testing/fixtures.ts';
import { fakeApi, renderWithProviders } from '../testing/render.tsx';
import { DocumentList } from './document-list.tsx';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const progress = (pending: number) => ({
  pending,
  approved: 5 - pending,
  corrected: 0,
  carriedOver: 0,
  total: 5,
});

describe('DocumentList', () => {
  it('puts what needs attention first and says so in one line', async () => {
    fakeApi([
      {
        path: '/documents',
        body: {
          documents: [
            makeSummary({ title: 'Reviewed lease', progress: progress(0) }),
            makeSummary({ title: 'New invoice', progress: progress(2) }),
            makeSummary({
              title: 'Broken scan',
              status: 'failed',
              failure: { code: 'no_text', message: 'The PDF has no text layer.' },
            }),
          ],
        },
      },
    ]);
    renderWithProviders(<DocumentList />);
    expect(await screen.findByText('1 failed, 1 needs review.')).toBeInTheDocument();
    const table = screen.getByRole('table');
    const titles = within(table)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(titles).toEqual(['Broken scan', 'New invoice', 'Reviewed lease']);
    expect(within(table).getByText('The PDF has no text layer.')).toBeInTheDocument();
    expect(within(table).getByText('2 of 5 need review')).toBeInTheDocument();
    expect(within(table).getByText('All 5 reviewed')).toBeInTheDocument();
  });

  it('retries a failed document', async () => {
    const user = userEvent.setup();
    const failed = makeSummary({
      id: '0193a000-0000-7000-8000-00000000d0c1',
      title: 'Broken scan',
      status: 'failed',
      failure: { code: 'llm_rate_limited', message: 'Rate limited.' },
    });
    const { calls } = fakeApi([
      { path: '/documents', body: { documents: [failed] } },
      {
        method: 'POST',
        path: `/documents/${failed.id}/retry`,
        status: 202,
        body: makeDocument({ status: 'queued' }),
      },
    ]);
    renderWithProviders(<DocumentList />);
    const table = await screen.findByRole('table');
    await user.click(
      within(table).getByRole('button', { name: 'Retry extraction of Broken scan' }),
    );
    expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/retry'))).toBe(true);
  });

  it('invites an upload when there are no documents', async () => {
    fakeApi([{ path: '/documents', body: { documents: [] } }]);
    renderWithProviders(<DocumentList />);
    expect(await screen.findByText('No documents yet.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Upload document' })).toHaveLength(2);
  });

  it('shows an error with a way to try again', async () => {
    fakeApi([
      {
        path: '/documents',
        status: 502,
        body: {
          type: '/problems/api-unavailable',
          title: 'API unavailable',
          status: 502,
          code: 'API_UNAVAILABLE',
          detail: 'The review service could not be reached. Try again in a moment.',
        },
      },
    ]);
    renderWithProviders(<DocumentList />);
    expect(
      await screen.findByText('The documents could not be loaded.', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
