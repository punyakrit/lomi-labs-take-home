import type { DocumentSummary, Value } from '@lomi/contracts';

/**
 * What a value asks of the reviewer, in the order the brief asks for: changed and pending first,
 * then gaps, then everything already decided (approved, corrected, carried over).
 */
export type Attention =
  'changed' | 'needs_review' | 'gap' | 'approved' | 'corrected' | 'carried_over';

const RANK: Readonly<Record<Attention, number>> = {
  changed: 0,
  needs_review: 1,
  gap: 2,
  approved: 3,
  corrected: 4,
  carried_over: 5,
};

export function attentionOf(value: Value): Attention {
  if (value.review.state !== 'pending') return value.review.state;
  if (value.status === 'gap') return 'gap';
  return value.comparison === 'changed' ? 'changed' : 'needs_review';
}

export const needsReview = (attention: Attention) =>
  attention === 'changed' || attention === 'needs_review' || attention === 'gap';

/** Stable: values keep their catalogue order within a group. */
export function orderValues(values: readonly Value[]): Value[] {
  return values
    .map((value, index) => ({ value, index, rank: RANK[attentionOf(value)] }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ value }) => value);
}

export interface Summary {
  readonly needReview: number;
  readonly counts: Readonly<Record<Attention, number>>;
  /** The sentence at the top of the page, for example "2 need review: 1 changed, 1 gap". */
  readonly headline: string | null;
  /** What has been decided already, for example "3 carried over from the previous version." */
  readonly detail: string | null;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function summarise(values: readonly Value[]): Summary {
  const counts: Record<Attention, number> = {
    changed: 0,
    needs_review: 0,
    gap: 0,
    approved: 0,
    corrected: 0,
    carried_over: 0,
  };
  for (const value of values) counts[attentionOf(value)] += 1;
  const needReview = counts.changed + counts.needs_review + counts.gap;

  const decided = [
    counts.approved > 0 ? `${String(counts.approved)} approved` : null,
    counts.corrected > 0 ? `${String(counts.corrected)} corrected` : null,
    counts.carried_over > 0
      ? `${String(counts.carried_over)} carried over from the previous version`
      : null,
  ].filter((part) => part !== null);
  const detail = decided.length === 0 ? null : `${decided.join(', ')}.`;

  if (values.length === 0) return { needReview, counts, headline: null, detail: null };
  if (needReview === 0) {
    const headline =
      values.length === 1
        ? 'The value is reviewed'
        : `All ${String(values.length)} values reviewed`;
    return { needReview, counts, headline, detail };
  }

  const reasons = [
    counts.changed > 0 ? `${String(counts.changed)} changed` : null,
    counts.gap > 0 ? `${String(counts.gap)} ${plural(counts.gap, 'gap', 'gaps')}` : null,
  ].filter((part) => part !== null);
  const lead = `${String(needReview)} ${plural(needReview, 'needs', 'need')} review`;
  const headline =
    reasons.length === 0
      ? lead
      : counts.needs_review === 0
        ? `${lead}: ${reasons.join(', ')}`
        : `${lead}, including ${reasons.join(' and ')}`;
  return { needReview, counts, headline, detail };
}

/** List order: failed (needs action), needs review, in progress, done; newest first within. */
export function orderDocuments(documents: readonly DocumentSummary[]): DocumentSummary[] {
  const rank = (document: DocumentSummary) => {
    if (document.status === 'failed') return 0;
    if (document.status === 'queued' || document.status === 'extracting') return 2;
    return document.progress.pending > 0 ? 1 : 3;
  };
  return documents
    .map((document, index) => ({ document, index, rank: rank(document) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        b.document.updatedAt.localeCompare(a.document.updatedAt) ||
        a.index - b.index,
    )
    .map(({ document }) => document);
}
