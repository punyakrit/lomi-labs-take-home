import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeDocument, makeValue } from '../testing/fixtures.ts';
import { api, ApiError } from './api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function respond(status: number, body: unknown, contentType = 'application/json') {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const reviewed = {
  ...makeValue(),
  documentId: '0193a000-0000-7000-8000-00000000d0c1',
  versionNumber: 1,
  isCurrent: true,
};

describe('api client', () => {
  it('calls the same-origin proxy and parses the response with the contract', async () => {
    const fetchMock = respond(200, makeDocument());
    const document = await api.getDocument('0193a000-0000-7000-8000-00000000d0c1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/documents/0193a000-0000-7000-8000-00000000d0c1',
    );
    expect(document.title).toBe('Invoice — Meridian Office Supplies');
  });

  it('rejects a response that breaks the contract instead of rendering it', async () => {
    respond(200, { ...makeDocument(), status: 'bogus' });
    await expect(api.getDocument('x')).rejects.toThrow(/unexpected response/u);
  });

  it('turns problem details into an ApiError with the stable code', async () => {
    respond(
      409,
      {
        type: '/problems/version-not-current',
        title: 'Version not current',
        status: 409,
        code: 'VERSION_NOT_CURRENT',
        detail: 'Only values of the current version 2 can be reviewed.',
      },
      'application/problem+json',
    );
    const error = await api
      .review('v', { action: 'approve', expectedSequence: null })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: 'VERSION_NOT_CURRENT',
      message: 'Only values of the current version 2 can be reviewed.',
      conflict: null,
    });
  });

  it('carries the current value on REVIEW_CONFLICT', async () => {
    respond(
      409,
      {
        type: '/problems/review-conflict',
        title: 'Review conflict',
        status: 409,
        code: 'REVIEW_CONFLICT',
        value: reviewed,
      },
      'application/problem+json',
    );
    const error = await api
      .review('v', { action: 'approve', expectedSequence: null })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'REVIEW_CONFLICT', conflict: { id: reviewed.id } });
  });

  it('tells a replay (200) from a new review (201)', async () => {
    const fetchMock = respond(200, reviewed);
    await expect(
      api.review('v', { action: 'approve', expectedSequence: null }),
    ).resolves.toMatchObject({
      replayed: true,
    });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ action: 'approve', expectedSequence: null });
    respond(201, reviewed);
    await expect(
      api.review('v', { action: 'approve', expectedSequence: null }),
    ).resolves.toMatchObject({
      replayed: false,
    });
  });

  it('explains a failure that is not problem details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await expect(api.listDocuments()).rejects.toMatchObject({
      status: 0,
      code: null,
      message: 'The server could not be reached. Check your connection and try again.',
    });
  });
});
