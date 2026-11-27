import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createPrismaClient } from './client.ts';
import { testDatabaseUrl, truncateAll } from './testing.ts';
import { modelCallsToday, reserveModelCall } from './usage.ts';

const db = createPrismaClient(testDatabaseUrl('db'));

beforeEach(async () => {
  await truncateAll(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe('reserveModelCall (daily cap on LLM calls)', () => {
  it('counts every call and refuses once the limit for today is reached', async () => {
    await expect(reserveModelCall(db, 2)).resolves.toBe(true);
    await expect(reserveModelCall(db, 2)).resolves.toBe(true);
    await expect(reserveModelCall(db, 2)).resolves.toBe(false);
    await expect(modelCallsToday(db)).resolves.toBe(2);
  });

  it('never lets concurrent workers overshoot the limit', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => reserveModelCall(db, 5)));
    expect(results.filter(Boolean)).toHaveLength(5);
    await expect(modelCallsToday(db)).resolves.toBe(5);
  });

  it('counts without limiting when no limit is set', async () => {
    for (let index = 0; index < 3; index += 1) {
      await expect(reserveModelCall(db, null)).resolves.toBe(true);
    }
    await expect(modelCallsToday(db)).resolves.toBe(3);
  });

  it('starts every UTC day from zero', async () => {
    await db.$executeRaw`
      INSERT INTO llm_usage_day (day, calls)
      VALUES ((now() AT TIME ZONE 'utc')::date - 1, 500)`;
    await expect(reserveModelCall(db, 1)).resolves.toBe(true);
    await expect(modelCallsToday(db)).resolves.toBe(1);
  });
});
