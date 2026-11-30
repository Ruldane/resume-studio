import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import {
  artifactFilename,
  contentHash,
  distributeBlocks,
  normalizeText,
  RENDERER_VERSION,
  renderJson,
  renderMarkdown,
  renderPlainText,
  stableStringify,
  tokenize,
} from './index';

describe('text exporters', () => {
  it('markdown is deterministic and escapes unsafe inline links', () => {
    const doc = buildDemoResume();
    doc.sections[0]!.entries[0]!.bullets[0]!.text =
      'Text with [bad](javascript:alert(1)) and **bold** and [ok](https://example.com)';
    const a = renderMarkdown(doc);
    expect(renderMarkdown(doc)).toBe(a);
    expect(a).toContain('# Avery Lindqvist');
    expect(a).toContain('## Experience');
    expect(a).toContain('**bold**');
    expect(a).toContain('[ok](https://example.com)');
    expect(a).not.toMatch(/\]\(javascript:/);
  });

  it('plain text is deterministic and contains no markup', () => {
    const doc = buildDemoResume();
    const t = renderPlainText(doc);
    expect(renderPlainText(doc)).toBe(t);
    expect(t).toContain('Avery Lindqvist');
    expect(t).toContain('FastAPI');
    expect(t).not.toContain('**');
    expect(t).not.toContain('<');
  });

  it('public JSON excludes provenance by default and is key-sorted', () => {
    const doc = buildDemoResume();
    doc.sections[0]!.entries[0]!.bullets[0]!.claimIds = ['11111111-1111-4111-8111-111111111111'];
    doc.sections[0]!.entries[0]!.locked = true;
    const pub = renderJson(doc);
    expect(pub).not.toContain('claimIds');
    expect(pub).not.toContain('requirementIds');
    expect(pub).not.toContain('"locked"');
    expect(pub).not.toContain(doc.candidateId);
    expect(renderJson(doc)).toBe(pub);
    const priv = renderJson(doc, { includeProvenance: true });
    expect(priv).toContain('claimIds');
    expect(priv).toContain('11111111-1111-4111-8111-111111111111');
    expect(JSON.parse(pub).header.fullName).toBe('Avery Lindqvist');
  });
});

describe('hashing and filenames', () => {
  it('stableStringify sorts keys', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(
      '{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}',
    );
  });

  it('contentHash is stable and changes with content or style', () => {
    const a = buildDemoResume();
    const b = buildDemoResume();
    expect(contentHash(a)).toBe(contentHash(b));
    expect(contentHash(a)).toMatch(/^[0-9a-f]{64}$/);
    b.style = { ...b.style, accentColor: '#000000' };
    expect(contentHash(b)).not.toBe(contentHash(a));
    expect(RENDERER_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('sanitises artifact filenames', () => {
    expect(
      artifactFilename({
        candidateName: 'Avery Lindqvist',
        company: 'Harbourline',
        role: 'Senior AI Engineer',
        kind: 'resume',
        version: 3,
        ext: 'pdf',
      }),
    ).toBe('Avery_Lindqvist_Harbourline_Senior_AI_Engineer_Resume_v3.pdf');
    expect(
      artifactFilename({ candidateName: 'Zoë  O’Brien/..\\', kind: 'letter', version: 1, ext: '.DOCX' }),
    ).toBe('Zoe_O_Brien_Cover_Letter_v1.docx');
    expect(artifactFilename({ candidateName: '', kind: 'resume', version: 2, ext: 'md' })).toBe(
      'Candidate_Resume_v2.md',
    );
  });
});

describe('normalisation', () => {
  it('folds case, ligatures, bullets, dashes and hyphenated line breaks', () => {
    expect(normalizeText('ﬁle • Event-\ndriven — DONE')).toBe('file event-driven done');
    expect(tokenize('Built **FastAPI** services; p95 820 ms → 190 ms')).toEqual([
      'built',
      'fastapi',
      'services',
      'p95',
      '820',
      'ms',
      '190',
      'ms',
    ]);
  });
});

describe('distributeBlocks (pure pagination)', () => {
  const blk = (id: string, h: number, keepWithNext = false, padTop = 0) => ({
    id,
    flow: 'main' as const,
    height: h,
    padTop,
    keepWithNext,
  });

  it('fills pages in order', () => {
    const r = distributeBlocks([blk('a', 40), blk('b', 40), blk('c', 40)], 100);
    expect(r.pages).toBe(2);
    expect(r.assignments.main).toEqual([['a', 'b'], ['c']]);
    expect(r.overflow).toEqual([]);
  });

  it('keeps a heading with the next block', () => {
    const r = distributeBlocks([blk('a', 70), blk('h', 10, true), blk('b', 30)], 100);
    expect(r.assignments.main).toEqual([['a'], ['h', 'b']]);
  });

  it('removes top padding for the first block of a page', () => {
    const r = distributeBlocks([blk('a', 90), blk('b', 30, false, 25)], 100);
    expect(r.assignments.main).toEqual([['a'], ['b']]);
    expect(r.atTop).toContain('b');
  });

  it('reports a block taller than a page as overflow without losing it', () => {
    const r = distributeBlocks([blk('a', 20), blk('big', 150), blk('c', 10)], 100);
    expect(r.overflow.map((o) => o.blockId)).toEqual(['big']);
    expect(r.assignments.main.flat()).toEqual(['a', 'big', 'c']);
  });
});
