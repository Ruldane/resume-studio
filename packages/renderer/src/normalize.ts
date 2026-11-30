/**
 * Text normalisation shared by expected-text generation and artifact verification.
 * Both sides go through exactly the same functions so comparisons are symmetric.
 */
const BULLETS_AND_DASHES = /[•‣⁃⁌⁍∙▪▫●◦·‐‑‒–—―−→|]/g;

export function normalizeText(input: string): string {
  return (
    input
      .normalize('NFKC')
      .replace(/­/g, '') // soft hyphens
      .replace(/[​-‍﻿]/g, '') // zero-width characters
      // a hyphen at a line break joins the two halves (the hyphen itself is kept)
      .replace(/(\p{L})-[ \t]*\r?\n\s*(\p{L})/gu, '$1-$2')
      .toLowerCase()
      .replace(BULLETS_AND_DASHES, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Word tokens (letters and digits) of normalised text. Punctuation is never a token. */
export function tokenize(input: string): string[] {
  return normalizeText(input)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}
