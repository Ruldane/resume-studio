import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { BLOCK_HASH_LENGTH, blockHash, canonicalJson, documentHash, sha256Hex, textHash } from './index';

const nodeSha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('sha256Hex', () => {
  it('matches known vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('matches node:crypto for ASCII, multi-byte and multi-block inputs', () => {
    const inputs = [
      'a',
      'Résumé — naïve façade ✓',
      '🙂 emoji and 日本語',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(63),
      'x'.repeat(64),
      'y'.repeat(1000),
      buildDemoResume().summary[0]!.text,
    ];
    for (const s of inputs) expect(sha256Hex(s)).toBe(nodeSha(s));
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every depth and is independent of insertion order', () => {
    const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } };
    const b = { a: { c: 'x', d: [3, { y: 2, z: 1 }] }, b: 1 };
    expect(canonicalJson(a)).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it('sorts integer-like keys lexicographically, drops undefined and nulls non-finite numbers', () => {
    expect(canonicalJson({ 10: 'a', 2: 'b', u: undefined })).toBe('{"10":"a","2":"b"}');
    expect(canonicalJson([undefined, Number.NaN, Number.POSITIVE_INFINITY])).toBe('[null,null,null]');
    expect(canonicalJson(undefined)).toBe('null');
  });

  it('rejects cycles and bigint', () => {
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(() => canonicalJson(cyc)).toThrow(/circular/);
    expect(() => canonicalJson({ n: 1n })).toThrow(/bigint/);
  });
});

describe('document and block hashes', () => {
  it('documentHash is stable across clones and changes with content', () => {
    const doc = buildDemoResume();
    const h = documentHash(doc);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(documentHash(structuredClone(doc))).toBe(h);
    const changed = structuredClone(doc);
    changed.summary[0]!.text += ' ';
    expect(documentHash(changed)).not.toBe(h);
  });

  it('blockHash is the first 16 hex chars of sha256(text) and ignores non-text fields', () => {
    const block = buildDemoResume().summary[0]!;
    expect(BLOCK_HASH_LENGTH).toBe(16);
    expect(blockHash(block)).toBe(nodeSha(block.text).slice(0, 16));
    const relocked: typeof block = { ...block, locked: true, claimIds: [] };
    expect(blockHash(relocked)).toBe(blockHash(block));
    expect(textHash(block.text)).toBe(blockHash(block));
    expect(blockHash({ text: `${block.text}.` })).not.toBe(blockHash(block));
  });
});
