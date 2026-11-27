import { afterEach, describe, expect, it, vi } from 'vitest';

import { forward } from './route.ts';

const config = { API_URL: 'http://api.internal:3001', API_PROXY_TIMEOUT_MS: 5_000 };

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response | Error) {
  const fetchMock = vi.fn((_url: URL, _init: RequestInit) =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('the same-origin API proxy (ADR 0014)', () => {
  it('forwards method, path, query, body and selected headers to API_URL', async () => {
    const fetchMock = stubFetch(
      new Response('{"ok":true}', {
        status: 201,
        headers: {
          'content-type': 'application/json',
          location: '/documents/abc/versions/2',
          'x-request-id': 'req-1',
          'set-cookie': 'not=forwarded',
        },
      }),
    );
    const request = new Request('http://web.local/api/documents/abc/versions?x=1', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=b',
        cookie: 'secret=1',
        'x-forwarded-for': '203.0.113.7',
      },
      body: 'payload',
    });

    const response = await forward(request, ['documents', 'abc', 'versions'], config);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://api.internal:3001/documents/abc/versions?x=1');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('multipart/form-data; boundary=b');
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
    expect(new Headers(init?.headers).get('x-forwarded-for')).toBe('203.0.113.7');
    expect(init?.body).toBeInstanceOf(ReadableStream);
    expect(response.status).toBe(201);
    expect(response.headers.get('location')).toBe('/api/documents/abc/versions/2');
    expect(response.headers.get('x-request-id')).toBe('req-1');
    expect(response.headers.has('set-cookie')).toBe(false);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('encodes each path segment so a request cannot leave the API host', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 200 }));
    await forward(new Request('http://web.local/api/x'), ['documents', 'a/b?c'], config);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'http://api.internal:3001/documents/a%2Fb%3Fc',
    );

    for (const segments of [[], ['..', 'x'], ['', 'evil.example']]) {
      const response = await forward(new Request('http://web.local/api/x'), segments, config);
      expect(response.status).toBe(404);
    }
  });

  it('answers 504 when the API does not answer in time, and logs both failures', async () => {
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    stubFetch(new DOMException('The operation timed out.', 'TimeoutError'));
    const timedOut = await forward(
      new Request('http://web.local/api/documents'),
      ['documents'],
      config,
    );
    expect(timedOut.status).toBe(504);
    stubFetch(new TypeError('fetch failed'));
    await forward(new Request('http://web.local/api/documents'), ['documents'], config);
    expect(
      log.mock.calls.map(([line]) => JSON.parse(String(line)) as { msg: string }),
    ).toMatchObject([{ msg: 'api did not answer in time' }, { msg: 'api unreachable' }]);
    log.mockRestore();
  });

  it('answers 502 problem details when the API cannot be reached', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    stubFetch(new TypeError('fetch failed'));
    const response = await forward(
      new Request('http://web.local/api/documents'),
      ['documents'],
      config,
    );
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    await expect(response.json()).resolves.toMatchObject({
      status: 502,
      code: 'API_UNAVAILABLE',
    });
  });
});
