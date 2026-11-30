/**
 * Low-level keyword normalization shared by the taxonomy and keyword modules (kept separate to avoid an
 * import cycle). All functions are pure and deterministic.
 */

const COMBINING_MARKS = /\p{M}/gu;
const DASHES = /[‐-―−]/g;
const APOSTROPHES = /['‘’ʼ`]/g;
const APOSTROPHE_CHAR = /['‘’ʼ`]/;

/** Unicode-compatibility fold (NFKD), strip diacritics, lowercase, collapse whitespace. Keeps punctuation. */
export function normalizeKeyword(input: string): string {
  return input.normalize('NFKD').replace(COMBINING_MARKS, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Comparison key: normalized, with `-`, `_` and `/` treated as separators, apostrophes removed, other
 * punctuation dropped except characters meaningful in technology names (`+`, `#`, `&`, inner `.`).
 * Examples: "CI/CD" -> "ci cd", "C++" -> "c++", ".NET" -> ".net", "Node.js." -> "node.js".
 */
export function keywordKey(input: string, options: { preserveCase?: boolean } = {}): string {
  let s = input.normalize('NFKD').replace(COMBINING_MARKS, '');
  if (!options.preserveCase) s = s.toLowerCase();
  return s
    .replace(DASHES, '-')
    .replace(APOSTROPHES, '')
    .replace(/[-_/]/g, ' ')
    .replace(/[^\p{L}\p{N}+#.&\s]/gu, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .replace(/(^|\s)\.(?![\p{L}\p{N}])/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A string folded into key space plus a map from each key-space char back to original UTF-16 offsets. */
export type KeyedText = {
  lower: string;
  cased: string;
  origStart: number[];
  origEnd: number[];
};

function foldChar(ch: string): string {
  return ch.normalize('NFKD').replace(COMBINING_MARKS, '');
}

/**
 * Transforms free text into key space char-by-char (same rules as {@link keywordKey}) while recording the
 * original offsets, so matches can be reported as exact source spans.
 */
export function toKeyedText(text: string): KeyedText {
  const lowerChars: string[] = [];
  const casedChars: string[] = [];
  const origStart: number[] = [];
  const origEnd: number[] = [];
  const codepoints: { ch: string; start: number; end: number }[] = [];
  let offset = 0;
  for (const ch of text) {
    codepoints.push({ ch, start: offset, end: offset + ch.length });
    offset += ch.length;
  }
  const emit = (c: string, lc: string, start: number, end: number) => {
    if (c === ' ' && (casedChars.length === 0 || casedChars.at(-1) === ' ')) return;
    casedChars.push(c);
    lowerChars.push(lc);
    origStart.push(start);
    origEnd.push(end);
  };
  for (let i = 0; i < codepoints.length; i++) {
    const { ch, start, end } = codepoints[i]!;
    const folded = foldChar(ch).replace(DASHES, '-');
    for (const raw of folded) {
      let c = raw;
      if (APOSTROPHE_CHAR.test(c)) continue;
      if (/[-_/\s]/.test(c) || !/[\p{L}\p{N}+#.&]/u.test(c)) c = ' ';
      if (c === '.') {
        const next = codepoints[i + 1]?.ch ?? '';
        if (!/[\p{L}\p{N}]/u.test(foldChar(next))) c = ' ';
      }
      const lc = c.toLowerCase();
      emit(c, lc.length === c.length ? lc : c, start, end);
    }
  }
  return { lower: lowerChars.join(''), cased: casedChars.join(''), origStart, origEnd };
}

const WORD_CHAR = /[\p{L}\p{N}+#&]/u;

/** Finds `needle` (already a key) in keyed text at token boundaries; returns original-text spans. */
export function findKeyInText(
  keyed: KeyedText,
  needle: string,
  options: { caseSensitive: boolean; originalText: string },
): { start: number; end: number }[] {
  if (!needle) return [];
  const haystack = options.caseSensitive ? keyed.cased : keyed.lower;
  const spans: { start: number; end: number }[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    from = idx + 1;
    const before = idx > 0 ? haystack[idx - 1]! : ' ';
    const after = haystack[idx + needle.length] ?? ' ';
    if (WORD_CHAR.test(before) || WORD_CHAR.test(after)) continue;
    if (before === '.' && /[\p{L}\p{N}]/u.test(needle[0]!)) continue;
    const start = keyed.origStart[idx]!;
    const end = keyed.origEnd[idx + needle.length - 1]!;
    if (needle.length === 1) {
      // Single-letter terms (e.g. the R language) must not be glued to punctuation such as "C-level" or "R&D".
      const prev = options.originalText[start - 1] ?? ' ';
      const next = options.originalText[end] ?? ' ';
      if (/[-/&.'’]/.test(prev) || /[-/&'’]/.test(next)) continue;
    }
    spans.push({ start, end });
  }
  return spans;
}
