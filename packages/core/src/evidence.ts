/**
 * Evidence location with whitespace normalisation only (ADR 0006): every maximal run of Unicode
 * whitespace counts as one space. Matching is otherwise exact and case-sensitive.
 */

export interface NormalisedText {
  /** The text with each whitespace run replaced by a single space. */
  readonly text: string;
  /** For each index in `text`, the index of the same character in the original string. */
  readonly toOriginal: Int32Array;
}

export interface QuoteLocation {
  /** Offset of the first matched character in the original text. */
  readonly start: number;
  /** Offset just after the last matched character in the original text. */
  readonly end: number;
  /** How many times the quote occurs (overlaps included). */
  readonly occurrences: number;
}

const WHITESPACE = /\s/u;

export function normaliseWhitespace(input: string): NormalisedText {
  const characters: string[] = [];
  const positions: number[] = [];
  let inWhitespace = false;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index] ?? '';
    if (WHITESPACE.test(character)) {
      if (!inWhitespace) {
        characters.push(' ');
        positions.push(index);
      }
      inWhitespace = true;
    } else {
      characters.push(character);
      positions.push(index);
      inWhitespace = false;
    }
  }
  return { text: characters.join(''), toOriginal: Int32Array.from(positions) };
}

/** Whitespace-normalised and trimmed form of a quote or value. */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/gu, ' ').trim();
}

/** Finds `quote` in `text` (whitespace-normalised on both sides), with offsets into `text`. */
export function locateQuote(text: string, quote: string): QuoteLocation | null {
  const needle = collapseWhitespace(quote);
  if (needle === '') return null;
  const haystack = normaliseWhitespace(text);
  const first = haystack.text.indexOf(needle);
  if (first === -1) return null;

  let occurrences = 0;
  for (let at = first; at !== -1; at = haystack.text.indexOf(needle, at + 1)) occurrences += 1;

  // The needle is trimmed, so its first and last characters are not whitespace and map to
  // single characters of the original text.
  const start = haystack.toOriginal[first] ?? 0;
  const end = (haystack.toOriginal[first + needle.length - 1] ?? 0) + 1;
  return { start, end, occurrences };
}

/** Whether `needle` occurs in `haystack`, both whitespace-normalised. An empty needle never matches. */
export function containsNormalised(haystack: string, needle: string): boolean {
  const target = collapseWhitespace(needle);
  return target !== '' && normaliseWhitespace(haystack).text.includes(target);
}
