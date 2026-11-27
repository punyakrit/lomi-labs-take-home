import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';

import { makeQueryClient, Providers } from '../components/providers.tsx';

/** A route of the fake API: method and path under /api, and what it answers. */
export interface FakeRoute {
  readonly method?: string;
  readonly path: string | RegExp;
  readonly status?: number;
  /** The response body as JSON. */
  readonly body: unknown;
}

/**
 * Replaces fetch with a fake of the same-origin API. Unmatched requests fail the test loudly.
 * Returns the recorded calls, so tests can assert what the UI sent.
 */
export function fakeApi(routes: readonly FakeRoute[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = input.replace(/^\/api/u, '');
    const body: unknown =
      typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? null);
    calls.push({ method, path, body });
    const route = routes.find(
      (candidate) =>
        (candidate.method ?? 'GET') === method &&
        (typeof candidate.path === 'string' ? candidate.path === path : candidate.path.test(path)),
    );
    if (route === undefined) throw new Error(`Unexpected request ${method} ${path}`);
    const status = route.status ?? 200;
    const payload = route.body;
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status,
        headers: {
          'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
        },
      }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function renderWithProviders(ui: ReactElement): RenderResult {
  return render(<Providers client={makeQueryClient()}>{ui}</Providers>);
}
