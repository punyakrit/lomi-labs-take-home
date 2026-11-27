import { describe, expect, it } from 'vitest';

import { GET } from './route.ts';

describe('GET /healthz', () => {
  it('reports liveness as JSON', async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});
