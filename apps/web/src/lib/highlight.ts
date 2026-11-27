export interface QuoteRange {
  readonly id: string;
  /** Offsets into the version's parsed text, as stored with the value. */
  readonly start: number;
  readonly end: number;
}

export interface TextSegment {
  readonly text: string;
  /** Values whose quote covers this piece, in the order the ranges were given. */
  readonly valueIds: readonly string[];
  /** Values whose quote starts here: the scroll target for each value. */
  readonly startsValues: readonly string[];
}

/**
 * Splits a version's parsed text at every quote boundary so each piece can be rendered once,
 * marked by every value whose quote covers it. Quotes may overlap or nest.
 */
export function segmentText(text: string, ranges: readonly QuoteRange[]): TextSegment[] {
  if (text === '') return [];
  const valid = ranges.filter(
    (range) => range.start >= 0 && range.end <= text.length && range.start < range.end,
  );
  const cuts = [
    ...new Set([0, text.length, ...valid.flatMap((range) => [range.start, range.end])]),
  ].sort((a, b) => a - b);

  const segments: TextSegment[] = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const from = cuts[index] ?? 0;
    const to = cuts[index + 1] ?? text.length;
    segments.push({
      text: text.slice(from, to),
      valueIds: valid.filter((range) => range.start <= from && range.end >= to).map((r) => r.id),
      startsValues: valid.filter((range) => range.start === from).map((range) => range.id),
    });
  }
  return segments;
}
