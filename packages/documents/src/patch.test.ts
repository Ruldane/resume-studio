import { DomainError, type ResumeDocument } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import {
  applyAtomically,
  applyOperations,
  blockHash,
  canonicalJson,
  createLetterFromResume,
  findBlock,
  findEntry,
  sortedSections,
} from './index';

const R = 'Test rationale';
const hashOf = (doc: ResumeDocument, id: string) => blockHash(findBlock(doc, id)!.block);
const newBlock = (id: string, text = 'New bullet text') => ({
  id,
  kind: 'bullet' as const,
  text,
  claimIds: [],
  requirementIds: [],
  locked: false,
});
const harbour = {
  area: 'entry' as const,
  sectionId: 'sec-experience',
  entryId: 'exp-harbourline',
  field: 'bullets' as const,
};

describe('applyOperations: replaceText / removeBlock', () => {
  it('replaces text when oldHash matches and does not mutate the input', () => {
    const base = buildDemoResume();
    const snapshot = canonicalJson(base);
    const res = applyOperations(base, [
      {
        op: 'replaceText',
        blockId: 'blk-003',
        oldHash: hashOf(base, 'blk-003'),
        text: 'Rewritten.',
        rationale: R,
      },
    ]);
    expect(res.applied).toEqual([0]);
    expect(res.rejected).toEqual([]);
    expect(findBlock(res.doc, 'blk-003')!.block.text).toBe('Rewritten.');
    expect(canonicalJson(base)).toBe(snapshot);
  });

  it('rejects a stale oldHash without changing anything', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'replaceText', blockId: 'blk-003', oldHash: 'deadbeefdeadbeef', text: 'X', rationale: R },
      { op: 'removeBlock', blockId: 'blk-004', oldHash: 'deadbeefdeadbeef', rationale: R },
    ]);
    expect(res.applied).toEqual([]);
    expect(res.rejected.map((r) => [r.index, r.reason])).toEqual([
      [0, 'stale'],
      [1, 'stale'],
    ]);
    expect(canonicalJson(res.doc)).toBe(canonicalJson(base));
  });

  it('detects staleness against earlier operations in the same batch', () => {
    const base = buildDemoResume();
    const h = hashOf(base, 'blk-003');
    const res = applyOperations(base, [
      { op: 'replaceText', blockId: 'blk-003', oldHash: h, text: 'First edit', rationale: R },
      { op: 'replaceText', blockId: 'blk-003', oldHash: h, text: 'Second edit', rationale: R },
    ]);
    expect(res.applied).toEqual([0]);
    expect(res.rejected).toMatchObject([{ index: 1, reason: 'stale' }]);
    expect(findBlock(res.doc, 'blk-003')!.block.text).toBe('First edit');
  });

  it('protects locked blocks, entries and sections', () => {
    const base = buildDemoResume();
    base.summary[0]!.locked = true;
    base.sections[0]!.entries[1]!.locked = true; // exp-ledgerly: blk-008..011
    base.sections[1]!.locked = true; // projects: blk-015..019
    const ops = [
      { op: 'replaceText', blockId: 'blk-002', oldHash: hashOf(base, 'blk-002'), text: 'X', rationale: R },
      { op: 'removeBlock', blockId: 'blk-008', oldHash: hashOf(base, 'blk-008'), rationale: R },
      { op: 'replaceText', blockId: 'blk-015', oldHash: hashOf(base, 'blk-015'), text: 'X', rationale: R },
      {
        op: 'insertBlock',
        container: { area: 'entry', sectionId: 'sec-experience', entryId: 'exp-ledgerly', field: 'bullets' },
        afterBlockId: null,
        block: newBlock('blk-new'),
        rationale: R,
      },
      { op: 'moveSection', sectionId: 'sec-projects', toIndex: 0, rationale: R },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: { id: 'prj-new', kind: 'project', title: 'P' },
        rationale: R,
      },
    ];
    const res = applyOperations(base, ops);
    expect(res.applied).toEqual([]);
    expect(res.rejected.map((r) => r.reason)).toEqual([
      'locked',
      'locked',
      'locked',
      'locked',
      'locked',
      'locked',
    ]);
    expect(canonicalJson(res.doc)).toBe(canonicalJson(base));

    const allowed = applyOperations(base, ops.slice(0, 1), { lockedPolicy: 'allow' });
    expect(allowed.applied).toEqual([0]);
  });

  it('rejects unknown ids', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'replaceText', blockId: 'missing', oldHash: 'deadbeefdeadbeef', text: 'X', rationale: R },
      { op: 'moveSection', sectionId: 'missing', toIndex: 0, rationale: R },
      {
        op: 'addEntry',
        sectionId: 'missing',
        afterEntryId: null,
        entry: { id: 'e1', kind: 'custom', title: 'T' },
        rationale: R,
      },
      {
        op: 'insertBlock',
        container: harbour,
        afterBlockId: 'missing',
        block: newBlock('blk-x'),
        rationale: R,
      },
    ]);
    expect(res.rejected.map((r) => r.reason)).toEqual(['not_found', 'not_found', 'not_found', 'not_found']);
  });

  it('removes the headline by setting it to null', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'removeBlock', blockId: 'blk-001', oldHash: hashOf(base, 'blk-001'), rationale: R },
    ]);
    expect(res.doc.headline).toBeNull();
  });

  it('carries cited claim ids onto replaced text', () => {
    const base = buildDemoResume();
    const claim = '11111111-1111-4111-8111-111111111111';
    const res = applyOperations(base, [
      {
        op: 'replaceText',
        blockId: 'blk-004',
        oldHash: hashOf(base, 'blk-004'),
        text: 'Y',
        claimIds: [claim],
        rationale: R,
      },
    ]);
    expect(findBlock(res.doc, 'blk-004')!.block.claimIds).toEqual([claim]);
  });
});

describe('applyOperations: insertBlock / addEntry', () => {
  it('inserts after a given block or first when afterBlockId is null', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      {
        op: 'insertBlock',
        container: harbour,
        afterBlockId: 'blk-004',
        block: newBlock('blk-a'),
        rationale: R,
      },
      { op: 'insertBlock', container: harbour, afterBlockId: null, block: newBlock('blk-b'), rationale: R },
      {
        op: 'insertBlock',
        container: { area: 'summary' },
        afterBlockId: null,
        block: newBlock('blk-c'),
        rationale: R,
      },
    ]);
    expect(res.applied).toEqual([0, 1, 2]);
    const ids = findEntry(res.doc, 'exp-harbourline')!.entry.bullets.map((b) => b.id);
    expect(ids.slice(0, 4)).toEqual(['blk-b', 'blk-003', 'blk-004', 'blk-a']);
    expect(res.doc.summary[0]!.id).toBe('blk-c');
  });

  it('rejects duplicate ids for inserted blocks and entries', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'insertBlock', container: harbour, afterBlockId: null, block: newBlock('blk-010'), rationale: R },
      {
        op: 'insertBlock',
        container: harbour,
        afterBlockId: null,
        block: newBlock('exp-ledgerly'),
        rationale: R,
      },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: { id: 'prj-quarry', kind: 'project', title: 'Dup' },
        rationale: R,
      },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: { id: 'prj-new', kind: 'project', title: 'Nested dup', bullets: [newBlock('blk-003')] },
        rationale: R,
      },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: {
          id: 'prj-new2',
          kind: 'project',
          title: 'Self dup',
          bullets: [newBlock('blk-z'), newBlock('blk-z')],
        },
        rationale: R,
      },
    ]);
    expect(res.applied).toEqual([]);
    expect(res.rejected.map((r) => r.reason)).toEqual([
      'duplicate_id',
      'duplicate_id',
      'duplicate_id',
      'duplicate_id',
      'duplicate_id',
    ]);
  });

  it('adds an entry after a given entry, or first when afterEntryId is null', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: 'prj-quarry',
        entry: { id: 'prj-a', kind: 'project', title: 'A' },
        rationale: R,
      },
      {
        op: 'addEntry',
        sectionId: 'sec-projects',
        afterEntryId: null,
        entry: { id: 'prj-b', kind: 'project', title: 'B' },
        rationale: R,
      },
    ]);
    expect(res.applied).toEqual([0, 1]);
    expect(res.doc.sections[1]!.entries.map((e) => e.id)).toEqual([
      'prj-b',
      'prj-quarry',
      'prj-a',
      'prj-routing',
    ]);
  });

  it('rejects containers that do not exist for the document kind', () => {
    const letter = createLetterFromResume(buildDemoResume());
    const res = applyOperations(letter, [
      {
        op: 'insertBlock',
        container: { area: 'summary' },
        afterBlockId: null,
        block: newBlock('blk-q'),
        rationale: R,
      },
      { op: 'moveSection', sectionId: 'sec-skills', toIndex: 0, rationale: R },
    ]);
    expect(res.rejected.map((r) => r.reason)).toEqual(['not_found', 'unsupported']);
    const ok = applyOperations(letter, [
      {
        op: 'insertBlock',
        container: { area: 'letter_body' },
        afterBlockId: null,
        block: newBlock('blk-q'),
        rationale: R,
      },
    ]);
    expect(ok.doc.body[0]!.id).toBe('blk-q');
  });

  it('rejects malformed operations and schema-invalid results', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'teleport', rationale: R },
      { op: 'replaceText', blockId: 'blk-003', oldHash: hashOf(base, 'blk-003'), text: 'x', rationale: '' },
      {
        op: 'insertBlock',
        container: harbour,
        afterBlockId: null,
        block: { ...newBlock('bad id!') },
        rationale: R,
      },
    ]);
    expect(res.rejected.map((r) => r.reason)).toEqual([
      'invalid_operation',
      'invalid_operation',
      'invalid_operation',
    ]);
  });
});

describe('applyOperations: moveSection', () => {
  it('reorders sections and renumbers order 0..n-1', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'moveSection', sectionId: 'sec-skills', toIndex: 0, rationale: R },
    ]);
    expect(res.applied).toEqual([0]);
    expect(res.doc.sections.map((s) => [s.id, s.order])).toEqual([
      ['sec-skills', 0],
      ['sec-experience', 1],
      ['sec-projects', 2],
      ['sec-education', 3],
      ['sec-certs', 4],
      ['sec-languages', 5],
    ]);
    expect(base.sections[2]!.order).toBe(2);
  });

  it('normalises gaps in order values and rejects out-of-range indexes', () => {
    const base = buildDemoResume();
    base.sections.forEach((s, i) => {
      s.order = (5 - i) * 10; // reverse display order with gaps
    });
    const res = applyOperations(base, [
      { op: 'moveSection', sectionId: 'sec-experience', toIndex: 0, rationale: R },
      { op: 'moveSection', sectionId: 'sec-experience', toIndex: 6, rationale: R },
    ]);
    expect(res.applied).toEqual([0]);
    expect(res.rejected).toMatchObject([{ index: 1, reason: 'invalid_operation' }]);
    expect(sortedSections(res.doc).map((s) => s.id)).toEqual([
      'sec-experience',
      'sec-languages',
      'sec-certs',
      'sec-education',
      'sec-skills',
      'sec-projects',
    ]);
    expect(res.doc.sections.map((s) => s.order)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('applyOperations: setStyle', () => {
  it('merges a valid style patch', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      {
        op: 'setStyle',
        patch: { fontSizePt: 11, marginsMm: { top: 14, right: 14, bottom: 14, left: 14 } },
        rationale: R,
      },
    ]);
    expect(res.applied).toEqual([0]);
    expect(res.doc.style.fontSizePt).toBe(11);
    expect(res.doc.style.marginsMm.top).toBe(14);
    expect(res.doc.style.templateId).toBe(base.style.templateId);
  });

  it('rejects out-of-bounds or unknown style values', () => {
    const base = buildDemoResume();
    const res = applyOperations(base, [
      { op: 'setStyle', patch: { fontSizePt: 30 }, rationale: R },
      { op: 'setStyle', patch: { accentColor: 'red' }, rationale: R },
      { op: 'setStyle', patch: { bodyFont: 'comic-sans' }, rationale: R },
    ]);
    expect(res.applied).toEqual([]);
    expect(res.rejected.map((r) => r.reason)).toEqual(['invalid_style', 'invalid_style', 'invalid_style']);
    expect(res.doc.style).toEqual(base.style);
  });
});

describe('applyAtomically', () => {
  it('applies an accepted subset and leaves the base untouched', () => {
    const base = buildDemoResume();
    const snapshot = canonicalJson(base);
    const proposal = [
      {
        op: 'replaceText',
        blockId: 'blk-003',
        oldHash: hashOf(base, 'blk-003'),
        text: 'Accepted change',
        rationale: R,
      },
      { op: 'removeBlock', blockId: 'blk-007', oldHash: hashOf(base, 'blk-007'), rationale: R },
      { op: 'setStyle', patch: { fontSizePt: 11 }, rationale: R },
    ];
    const accepted = [proposal[0]!, proposal[2]!];
    const next = applyAtomically(base, accepted);
    expect(findBlock(next, 'blk-003')!.block.text).toBe('Accepted change');
    expect(findBlock(next, 'blk-007')).toBeDefined();
    expect(next.style.fontSizePt).toBe(11);
    expect(canonicalJson(base)).toBe(snapshot);
  });

  it('applies nothing when any operation is rejected (stale → stale_revision)', () => {
    const base = buildDemoResume();
    const snapshot = canonicalJson(base);
    const ops = [
      { op: 'replaceText', blockId: 'blk-003', oldHash: hashOf(base, 'blk-003'), text: 'Good', rationale: R },
      { op: 'replaceText', blockId: 'blk-004', oldHash: 'stale0000000000', text: 'Bad', rationale: R },
    ];
    let err: unknown;
    try {
      applyAtomically(base, ops);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('stale_revision');
    expect((err as DomainError).details).toMatchObject({ rejected: [{ index: 1, reason: 'stale' }] });
    expect(canonicalJson(base)).toBe(snapshot);
  });

  it('maps locked rejections to policy_blocked and others to validation_failed', () => {
    const base = buildDemoResume();
    base.summary[0]!.locked = true;
    expect(() =>
      applyAtomically(base, [
        { op: 'replaceText', blockId: 'blk-002', oldHash: hashOf(base, 'blk-002'), text: 'X', rationale: R },
      ]),
    ).toThrow(expect.objectContaining({ code: 'policy_blocked' }));
    expect(() => applyAtomically(base, [{ op: 'setStyle', patch: { lineHeight: 9 }, rationale: R }])).toThrow(
      expect.objectContaining({ code: 'validation_failed' }),
    );
  });
});
