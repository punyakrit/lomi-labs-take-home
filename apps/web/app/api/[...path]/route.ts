import { PROBLEM_CONTENT_TYPE, type Problem } from '@lomi/contracts';

import { webConfig, type WebConfig } from '../../../src/server/config.ts';

/**
 * The browser's only way to the API (ADR 0014): `/api/<path>` is forwarded to `API_URL/<path>`.
 * Bodies are streamed both ways (uploads are never buffered here); only the headers the API needs
 * are forwarded, so cookies and other browser headers never reach it.
 */

/**
 * x-forwarded-for carries the client address set by the TLS proxy in front (Caddy overwrites any
 * client-sent value); the API trusts it only from configured proxy addresses (ADR 0020).
 */
const REQUEST_HEADERS = ['content-type', 'accept', 'x-request-id', 'x-forwarded-for'];
const RESPONSE_HEADERS = ['content-type', 'location', 'x-request-id', 'cache-control'];

function problem(status: number, code: Problem['code'], title: string, detail: string): Response {
  const body: Problem = {
    type: `/problems/${code.toLowerCase().replaceAll('_', '-')}`,
    title,
    status,
    code,
    detail,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE },
  });
}

export async function forward(
  request: Request,
  segments: readonly string[],
  config: Pick<WebConfig, 'API_URL' | 'API_PROXY_TIMEOUT_MS'>,
): Promise<Response> {
  // Each segment is encoded, so "a/b", ".." or an empty segment can never change the target.
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === '' || /^\.\.?$/u.test(segment))
  ) {
    return problem(404, 'NOT_FOUND', 'Not found', 'No such API path.');
  }
  const target = new URL(config.API_URL);
  target.pathname = `${target.pathname.replace(/\/$/u, '')}/${segments.map(encodeURIComponent).join('/')}`;
  target.search = new URL(request.url).search;

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null;

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : null,
      // Required by fetch to stream a request body.
      duplex: 'half',
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(config.API_PROXY_TIMEOUT_MS)]),
    } as RequestInit & { duplex: 'half' });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    // One JSON line on stderr, like the other services' logs: the path, never a body.
    process.stderr.write(
      `${JSON.stringify({
        level: 'error',
        service: 'web',
        msg: timedOut ? 'api did not answer in time' : 'api unreachable',
        method: request.method,
        path: target.pathname,
        error: error instanceof Error ? error.message : String(error),
      })}\n`,
    );
    return timedOut
      ? problem(
          504,
          'API_UNAVAILABLE',
          'API timeout',
          'The review service did not answer in time. Try again in a moment.',
        )
      : problem(
          502,
          'API_UNAVAILABLE',
          'API unavailable',
          'The review service could not be reached. Try again in a moment.',
        );
  }

  const responseHeaders = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value === null) continue;
    // The API's Location is relative to the API; through the proxy it lives under /api.
    responseHeaders.set(
      name,
      name === 'location' && value.startsWith('/') ? `/api${value}` : value,
    );
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

async function handle(
  request: Request,
  context: RouteContext<'/api/[...path]'>,
): Promise<Response> {
  const { path } = await context.params;
  return forward(request, path, webConfig());
}

export const GET = handle;
export const POST = handle;
