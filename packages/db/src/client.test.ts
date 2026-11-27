import { describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';

describe('createPrismaClient', () => {
  it('builds a client without opening a connection', async () => {
    const client = createPrismaClient('postgresql://user:pass@127.0.0.1:1/unused');
    expect(typeof client.$transaction).toBe('function');
    await expect(client.$disconnect()).resolves.toBeUndefined();
  });
});
