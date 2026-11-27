import { describe, expect, it } from 'vitest';

import { POLL_MS, pollListWhileActive, pollWhileActive } from './queries.ts';

describe('polling (ADR 0012)', () => {
  it('polls a document or version only while its run is queued or extracting', () => {
    expect(pollWhileActive('queued')).toBe(POLL_MS);
    expect(pollWhileActive('extracting')).toBe(POLL_MS);
    for (const settled of ['extracted', 'failed', 'superseded', undefined]) {
      expect(pollWhileActive(settled)).toBe(false);
    }
  });

  it('polls the list only while some document is in progress, and stops when all settle', () => {
    expect(pollListWhileActive([{ status: 'extracted' }, { status: 'extracting' }])).toBe(POLL_MS);
    expect(pollListWhileActive([{ status: 'extracted' }, { status: 'failed' }])).toBe(false);
    expect(pollListWhileActive([])).toBe(false);
    expect(pollListWhileActive(undefined)).toBe(false);
  });
});
