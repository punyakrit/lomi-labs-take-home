/** Review actions and origins; mirror the `review_action` and `review_origin` database enums. */
export const REVIEW_ACTIONS = ['approve', 'correct'] as const;
export const REVIEW_ORIGINS = ['reviewer', 'carried_over'] as const;

export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
export type ReviewOrigin = (typeof REVIEW_ORIGINS)[number];

/** The four progress buckets from the brief. */
export const REVIEW_STATES = ['pending', 'approved', 'corrected', 'carried_over'] as const;

export type ReviewState = (typeof REVIEW_STATES)[number];

export interface Progress {
  readonly pending: number;
  readonly approved: number;
  readonly corrected: number;
  readonly carriedOver: number;
  readonly total: number;
}

/** State of a value from its latest (effective) review, if any (ADR 0007). */
export function reviewState(
  latest: { readonly action: ReviewAction; readonly origin: ReviewOrigin } | null,
): ReviewState {
  if (latest === null) return 'pending';
  if (latest.origin === 'carried_over') return 'carried_over';
  return latest.action === 'approve' ? 'approved' : 'corrected';
}

export function summariseProgress(states: readonly ReviewState[]): Progress {
  const count = (state: ReviewState) => states.filter((candidate) => candidate === state).length;
  return {
    pending: count('pending'),
    approved: count('approved'),
    corrected: count('corrected'),
    carriedOver: count('carried_over'),
    total: states.length,
  };
}
