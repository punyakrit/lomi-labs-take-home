'use client';

import type { Value } from '@lomi/contracts';
import { useEffect, useMemo, useRef } from 'react';

import { attentionOf, type Attention } from '../lib/attention.ts';
import { segmentText } from '../lib/highlight.ts';

/** Every passage is underlined in its value's state colour; the selected one is also tinted. */
const UNDERLINE: Readonly<Record<Attention, string>> = {
  changed: 'decoration-changed-stripe decoration-2',
  needs_review: 'decoration-review-stripe decoration-2',
  gap: 'decoration-gap-stripe decoration-2',
  approved: 'decoration-rule-strong decoration-1',
  corrected: 'decoration-rule-strong decoration-1',
  carried_over: 'decoration-rule-strong decoration-1',
};

/** Selected passages take the value's state tint. */
const SELECTED_TINT: Readonly<Record<Attention, string>> = {
  changed: 'bg-changed-tint ring-changed-stripe',
  needs_review: 'bg-review-tint ring-review-stripe',
  gap: 'bg-gap-tint ring-gap-stripe',
  approved: 'bg-approved-tint ring-approved-stripe',
  corrected: 'bg-corrected-tint ring-corrected-stripe',
  carried_over: 'bg-carried-tint ring-carried-stripe',
};

export const passageId = (valueId: string) => `passage-${valueId}`;

const ORDER: readonly Attention[] = [
  'changed',
  'needs_review',
  'gap',
  'approved',
  'corrected',
  'carried_over',
];

/** Where quotes overlap, the piece takes the most urgent state among them. */
function strongest(ids: readonly string[], attention: ReadonlyMap<string, Attention>): Attention {
  const states = ids.map((id) => attention.get(id) ?? 'carried_over');
  return ORDER.find((state) => states.includes(state)) ?? 'carried_over';
}

/**
 * The version's parsed text with every evidence passage marked at its stored offsets. The text
 * is shown as the machine read it (monospace, original line breaks), which is what the quotes
 * were checked against.
 */
export function DocumentText({
  text,
  values,
  selectedId,
  fileName,
  versionNumber,
}: {
  text: string | null;
  values: readonly Value[];
  selectedId: string | null;
  fileName: string;
  versionNumber: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const segments = useMemo(
    () =>
      text === null
        ? []
        : segmentText(
            text,
            values.flatMap((value) =>
              value.evidence === null
                ? []
                : [{ id: value.id, start: value.evidence.start, end: value.evidence.end }],
            ),
          ),
    [text, values],
  );
  const attention = useMemo(
    () => new Map(values.map((value) => [value.id, attentionOf(value)])),
    [values],
  );
  const labels = useMemo(() => new Map(values.map((value) => [value.id, value.label])), [values]);

  useEffect(() => {
    if (selectedId === null) return;
    const target = container.current?.querySelector<HTMLElement>(
      `#${CSS.escape(passageId(selectedId))}`,
    );
    if (target === undefined || target === null || typeof target.scrollIntoView !== 'function')
      return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  }, [selectedId]);

  return (
    <section
      aria-labelledby="document-text-heading"
      className="rounded-lg border border-rule bg-white"
    >
      <div className="flex items-baseline justify-between gap-3 border-b border-rule px-4 py-2.5">
        <h2 id="document-text-heading" className="font-medium">
          Document text
        </h2>
        <p className="truncate text-xs text-muted">
          Version {versionNumber}, {fileName}
        </p>
      </div>
      <div
        ref={container}
        className="max-h-[70vh] overflow-auto px-4 py-3 lg:max-h-[calc(100vh-9rem)]"
      >
        {text === null ? (
          <p className="text-muted">The text appears here once the PDF has been read.</p>
        ) : (
          <pre className="font-mono text-xs leading-[1.6] whitespace-pre-wrap text-ink">
            {segments.map((segment, index) => {
              const anchors = segment.startsValues.map((id) => (
                <span key={id} id={passageId(id)} className="scroll-mt-16" />
              ));
              if (segment.valueIds.length === 0) {
                return (
                  <span key={index}>
                    {anchors}
                    {segment.text}
                  </span>
                );
              }
              const isSelected = selectedId !== null && segment.valueIds.includes(selectedId);
              const selectedAttention = isSelected ? attention.get(selectedId) : undefined;
              return (
                <mark
                  key={index}
                  data-values={segment.valueIds.join(' ')}
                  title={segment.valueIds.map((id) => labels.get(id)).join(', ')}
                  className={`underline underline-offset-[3px] ${UNDERLINE[strongest(segment.valueIds, attention)]} ${
                    selectedAttention === undefined
                      ? ''
                      : `rounded-sm ring-1 ${SELECTED_TINT[selectedAttention]}`
                  }`}
                >
                  {anchors}
                  {segment.text}
                </mark>
              );
            })}
          </pre>
        )}
      </div>
    </section>
  );
}
