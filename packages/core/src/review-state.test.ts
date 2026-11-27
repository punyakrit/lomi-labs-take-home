import { describe, expect, it } from 'vitest';

import { reviewState, summariseProgress } from './review-state.ts';

describe('reviewState', () => {
  it('is pending without a review', () => {
    expect(reviewState(null)).toBe('pending');
  });

  it('follows the latest review', () => {
    expect(reviewState({ action: 'approve', origin: 'reviewer' })).toBe('approved');
    expect(reviewState({ action: 'correct', origin: 'reviewer' })).toBe('corrected');
  });

  it('reports carried-over reviews separately, whatever their action', () => {
    expect(reviewState({ action: 'approve', origin: 'carried_over' })).toBe('carried_over');
    expect(reviewState({ action: 'correct', origin: 'carried_over' })).toBe('carried_over');
  });
});

describe('summariseProgress', () => {
  it('counts each state and the total', () => {
    expect(
      summariseProgress([
        'pending',
        'approved',
        'pending',
        'carried_over',
        'corrected',
        'carried_over',
      ]),
    ).toEqual({ pending: 2, approved: 1, corrected: 1, carriedOver: 2, total: 6 });
  });

  it('is all zeros for no values', () => {
    expect(summariseProgress([])).toEqual({
      pending: 0,
      approved: 0,
      corrected: 0,
      carriedOver: 0,
      total: 0,
    });
  });
});
