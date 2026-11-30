/**
 * Counts words as whitespace-separated tokens that contain at least one letter or digit, so stray
 * punctuation or markup markers (`—`, `**`) do not count while `C++`, `don't` and `state-of-the-art`
 * count as one word each. This mirrors how most employer forms count words.
 */
export function wordCount(text: string): number {
  let n = 0;
  for (const token of text.split(/\s+/u)) {
    if (/[\p{L}\p{N}]/u.test(token)) n++;
  }
  return n;
}

export type CharCountMode = 'codepoints' | 'utf16' | 'utf8_bytes';

const utf8 = new TextEncoder();

/**
 * Character count under a given definition: Unicode code points (default; what most humans expect),
 * UTF-16 code units (JavaScript `length`, HTML `maxlength`) or UTF-8 bytes (some backend limits).
 */
export function charCount(text: string, mode: CharCountMode = 'codepoints'): number {
  switch (mode) {
    case 'codepoints': {
      let n = 0;
      for (const _ of text) n++;
      return n;
    }
    case 'utf16':
      return text.length;
    case 'utf8_bytes':
      return utf8.encode(text).length;
  }
}
