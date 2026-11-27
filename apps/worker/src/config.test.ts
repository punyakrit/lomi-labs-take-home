import { describe, expect, it } from 'vitest';

import { loadConfig } from './config.ts';

const base = {
  DATABASE_URL: 'postgresql://lomi:lomi@localhost:5432/lomi',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadConfig', () => {
  it('reads the daily LLM call cap; unset, empty or 0 means no cap', () => {
    expect(loadConfig(base).LLM_DAILY_CALL_LIMIT).toBeNull();
    expect(loadConfig({ ...base, LLM_DAILY_CALL_LIMIT: '' }).LLM_DAILY_CALL_LIMIT).toBeNull();
    expect(loadConfig({ ...base, LLM_DAILY_CALL_LIMIT: '0' }).LLM_DAILY_CALL_LIMIT).toBeNull();
    expect(loadConfig({ ...base, LLM_DAILY_CALL_LIMIT: '300' }).LLM_DAILY_CALL_LIMIT).toBe(300);
    expect(() => loadConfig({ ...base, LLM_DAILY_CALL_LIMIT: '-1' })).toThrow(
      /LLM_DAILY_CALL_LIMIT/u,
    );
  });

  it('defaults to the real model, never the fake', () => {
    expect(loadConfig(base)).toMatchObject({
      LLM_PROVIDER: 'anthropic',
      ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    });
  });
});
