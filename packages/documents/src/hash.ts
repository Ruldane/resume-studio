import type { DocumentBlock } from '@resume-studio/domain';

/**
 * Hashing utilities for structured documents.
 *
 * `sha256Hex` is a small synchronous, dependency-free SHA-256 (FIPS 180-4) over the UTF-8 bytes of the
 * input. It is implemented in TypeScript instead of importing `node:crypto` so this package stays
 * isomorphic: the web editor bundles these helpers into client components, where `node:crypto` is not
 * available and Web Crypto `subtle.digest` is async-only. The test suite cross-checks it against
 * `node:crypto` for ASCII, multi-byte and multi-block inputs.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

const utf8 = new TextEncoder();

/** Lower-case hex SHA-256 of the UTF-8 encoding of `input`. */
export function sha256Hex(input: string): string {
  const msg = utf8.encode(input);
  const bitLen = msg.length * 8;
  const padded = new Uint8Array((((msg.length + 9 + 63) >> 6) << 6) >>> 0);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  // 64-bit big-endian length; inputs are far below 2^53 bits.
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h[0]!;
    let b = h[1]!;
    let c = h[2]!;
    let d = h[3]!;
    let e = h[4]!;
    let f = h[5]!;
    let g = h[6]!;
    let hh = h[7]!;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  let out = '';
  for (const v of h) out += v.toString(16).padStart(8, '0');
  return out;
}

function serialize(value: unknown, stack: object[]): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return Number.isFinite(value) ? JSON.stringify(value) : 'null';
    case 'boolean':
      return value ? 'true' : 'false';
    case 'bigint':
      throw new TypeError('canonicalJson cannot serialize bigint values');
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
  }
  const obj = value as Record<string, unknown> & { toJSON?: () => unknown };
  if (typeof obj.toJSON === 'function') return serialize(obj.toJSON(), stack);
  if (stack.includes(obj)) throw new TypeError('canonicalJson cannot serialize circular structures');
  stack.push(obj);
  let out: string;
  if (Array.isArray(obj)) {
    out = `[${obj.map((v) => serialize(v, stack) ?? 'null').join(',')}]`;
  } else {
    const parts: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      const s = serialize(obj[key], stack);
      if (s !== undefined) parts.push(`${JSON.stringify(key)}:${s}`);
    }
    out = `{${parts.join(',')}}`;
  }
  stack.pop();
  return out;
}

/**
 * Stable JSON: object keys sorted by UTF-16 code unit order at every depth, no whitespace,
 * `undefined`/functions omitted from objects (and `null` in arrays), non-finite numbers as `null`,
 * `toJSON()` honoured. Throws on cycles and bigint.
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, []) ?? 'null';
}

/** Full 64-hex-char SHA-256 of the canonical JSON of a document (content + style). */
export function documentHash(doc: unknown): string {
  return sha256Hex(canonicalJson(doc));
}

/**
 * Number of hex characters kept for block hashes. 16 hex chars = 64 bits of SHA-256, ample to detect
 * concurrent edits of a single block; it is a staleness guard, not a security boundary.
 */
export const BLOCK_HASH_LENGTH = 16;

/** Hash of a block's exact text (no normalisation), truncated to {@link BLOCK_HASH_LENGTH}. */
export function textHash(text: string): string {
  return sha256Hex(text).slice(0, BLOCK_HASH_LENGTH);
}

/**
 * Hash of a block's text, used as `oldHash` in `replaceText` / `removeBlock` proposal operations.
 * Only the text is hashed: changes to locks or provenance links do not make a text proposal stale.
 */
export function blockHash(block: Pick<DocumentBlock, 'text'>): string {
  return textHash(block.text);
}
