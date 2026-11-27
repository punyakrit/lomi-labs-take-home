import type { PrismaClient } from './client.ts';

/**
 * Daily cap on LLM calls, to protect a public demo from runaway cost. One row per UTC day
 * (`llm_usage_day`). A call is reserved before it is made, in one statement: the increment and
 * the limit check happen under the row's lock, so concurrent workers can never overshoot.
 *
 * Returns false when today's limit is reached. `limit = null` counts without limiting.
 */
export async function reserveModelCall(db: PrismaClient, limit: number | null): Promise<boolean> {
  const rows =
    limit === null
      ? await db.$queryRaw<{ calls: number }[]>`
          INSERT INTO "llm_usage_day" ("day", "calls")
          VALUES ((now() AT TIME ZONE 'utc')::date, 1)
          ON CONFLICT ("day") DO UPDATE SET "calls" = "llm_usage_day"."calls" + 1
          RETURNING "calls"`
      : await db.$queryRaw<{ calls: number }[]>`
          INSERT INTO "llm_usage_day" ("day", "calls")
          SELECT (now() AT TIME ZONE 'utc')::date, 1 WHERE ${limit} >= 1
          ON CONFLICT ("day") DO UPDATE SET "calls" = "llm_usage_day"."calls" + 1
          WHERE "llm_usage_day"."calls" < ${limit}
          RETURNING "calls"`;
  return rows.length === 1;
}

/** Model calls reserved so far today (UTC). */
export async function modelCallsToday(db: PrismaClient): Promise<number> {
  const [row] = await db.$queryRaw<{ calls: number }[]>`
    SELECT "calls" FROM "llm_usage_day" WHERE "day" = (now() AT TIME ZONE 'utc')::date`;
  return row?.calls ?? 0;
}
