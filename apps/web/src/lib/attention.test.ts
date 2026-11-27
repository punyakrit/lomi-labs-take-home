import { describe, expect, it } from 'vitest';

import { makeGap, makeReview, makeSummary, makeValue } from '../testing/fixtures.ts';
import { attentionOf, orderDocuments, orderValues, summarise } from './attention.ts';

const pending = (field: string, comparison: 'new' | 'changed' | 'unchanged' = 'new') =>
  makeValue({ field, label: field, comparison });
const reviewed = (field: string, state: 'approved' | 'corrected' | 'carried_over') =>
  makeValue({
    field,
    label: field,
    comparison: state === 'carried_over' ? 'unchanged' : 'new',
    review: {
      state,
      current: makeReview({
        action: state === 'corrected' ? 'correct' : 'approve',
        correctedValue: state === 'corrected' ? 'x' : null,
        origin: state === 'carried_over' ? 'carried_over' : 'reviewer',
      }),
    },
  });

describe('attentionOf', () => {
  it('puts changed first, then other pending values, then gaps, then reviewed values', () => {
    expect(attentionOf(pending('a', 'changed'))).toBe('changed');
    expect(attentionOf(pending('b'))).toBe('needs_review');
    expect(attentionOf(makeGap())).toBe('gap');
    expect(attentionOf(reviewed('c', 'approved'))).toBe('approved');
    expect(attentionOf(reviewed('d', 'corrected'))).toBe('corrected');
    expect(attentionOf(reviewed('e', 'carried_over'))).toBe('carried_over');
  });

  it('treats a reviewed gap as reviewed: confirming an absence is a decision', () => {
    const confirmed = makeGap({ review: { state: 'approved', current: makeReview() } });
    expect(attentionOf(confirmed)).toBe('approved');
  });
});

describe('orderValues', () => {
  it('orders by attention and keeps catalogue order within a group', () => {
    const values = [
      reviewed('carried', 'carried_over'),
      pending('new-1'),
      reviewed('approved', 'approved'),
      makeGap({ field: 'gap', label: 'gap' }),
      pending('changed-1', 'changed'),
      reviewed('corrected', 'corrected'),
      pending('new-2'),
      pending('changed-2', 'changed'),
    ];
    expect(orderValues(values).map((value) => value.field)).toEqual([
      'changed-1',
      'changed-2',
      'new-1',
      'new-2',
      'gap',
      'approved',
      'corrected',
      'carried',
    ]);
  });
});

describe('summarise', () => {
  it('says how many need review and why, as in "2 need review: 1 changed, 1 gap"', () => {
    const summary = summarise([
      pending('a', 'changed'),
      makeGap(),
      reviewed('b', 'carried_over'),
      reviewed('c', 'carried_over'),
    ]);
    expect(summary.headline).toBe('2 need review: 1 changed, 1 gap');
    expect(summary.detail).toBe('2 carried over from the previous version.');
  });

  it('uses "including" when the breakdown does not cover every pending value', () => {
    expect(summarise([pending('a'), pending('b'), makeGap()]).headline).toBe(
      '3 need review, including 1 gap',
    );
    expect(summarise([pending('a')]).headline).toBe('1 needs review');
    expect(summarise([pending('a', 'changed'), pending('b', 'changed')]).headline).toBe(
      '2 need review: 2 changed',
    );
  });

  it('says when everything is reviewed, and how', () => {
    const summary = summarise([
      reviewed('a', 'approved'),
      reviewed('b', 'corrected'),
      reviewed('c', 'carried_over'),
    ]);
    expect(summary).toMatchObject({
      needReview: 0,
      headline: 'All 3 values reviewed',
      detail: '1 approved, 1 corrected, 1 carried over from the previous version.',
    });
  });

  it('has nothing to say without values', () => {
    expect(summarise([])).toMatchObject({ needReview: 0, headline: null, detail: null });
  });
});

describe('orderDocuments', () => {
  it('puts failed documents first, then those needing review, then work in progress, then done', () => {
    const progress = (pending: number) => ({
      pending,
      approved: 5 - pending,
      corrected: 0,
      carriedOver: 0,
      total: 5,
    });
    const documents = [
      makeSummary({ title: 'done', progress: progress(0) }),
      makeSummary({ title: 'extracting', status: 'extracting' }),
      makeSummary({
        title: 'review-old',
        progress: progress(2),
        updatedAt: '2026-11-27T10:00:00.000Z',
      }),
      makeSummary({ title: 'failed', status: 'failed' }),
      makeSummary({
        title: 'review-new',
        progress: progress(1),
        updatedAt: '2026-11-27T11:00:00.000Z',
      }),
      makeSummary({ title: 'queued', status: 'queued' }),
    ];
    expect(orderDocuments(documents).map((document) => document.title)).toEqual([
      'failed',
      'review-new',
      'review-old',
      'extracting',
      'queued',
      'done',
    ]);
  });
});
