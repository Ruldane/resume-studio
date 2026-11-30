import type { DraftOperation } from '@resume-studio/ai';
import { applyOperations, findEntry } from '@resume-studio/documents';
import { buildDemoResume } from '@resume-studio/test-fixtures';
import { describe, expect, it } from 'vitest';
import { buildDraftOperations, type ClaimLite } from './run-tools';

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const FOREIGN = '33333333-3333-4333-8333-333333333333';
const REQ = '44444444-4444-4444-8444-444444444444';

const claims = new Map<string, ClaimLite>([
  [
    C1,
    {
      id: C1,
      entityLabel: 'Side project',
      predicate: 'built',
      valueText:
        'Built an open-source retrieval benchmark covering 12 datasets with pytest and GitHub Actions',
    },
  ],
  [C2, { id: C2, entityLabel: 'Harbourline', predicate: 'led', valueText: 'Mentored two engineers' }],
]);

const doc = buildDemoResume();
const firstEntry = doc.sections[0]!.entries[0]!;
const bullet = firstEntry.bullets[0]!;
const run = (ops: DraftOperation[], opts: { requirementIds?: ReadonlySet<string> } = {}) =>
  buildDraftOperations(doc, claims, ops, opts);

type Insert = Extract<DraftOperation, { op: 'insertBlock' }>;
const insert = (over: Partial<Insert> = {}): DraftOperation => ({
  op: 'insertBlock',
  sectionId: 'sec-experience',
  entryId: firstEntry.id,
  field: 'bullets',
  afterBlockId: null,
  text: 'Maintained an open-source retrieval benchmark across 12 datasets.',
  rationale: 'Adds the supported benchmark detail.',
  claimIds: [C1],
  requirementIds: [REQ],
  ...over,
});

describe('buildDraftOperations (deterministic guard)', () => {
  it('turns a supported insertBlock into a typed operation with a host-generated id, appended at the end', () => {
    const { operations, rejected } = run([insert()], { requirementIds: new Set([REQ]) });
    expect(rejected).toEqual([]);
    expect(operations).toHaveLength(1);
    const op = operations[0]!;
    if (op.op !== 'insertBlock') throw new Error('unreachable');
    expect(op.block.id).toMatch(/^blk-/);
    expect(op.block.claimIds).toEqual([C1]);
    expect(op.block.requirementIds).toEqual([REQ]);
    expect(op.afterBlockId).toBe(firstEntry.bullets.at(-1)!.id); // null means "at the end"
    expect(op.container).toMatchObject({ area: 'entry', entryId: firstEntry.id, field: 'bullets' });
    const applied = applyOperations(doc, [op]);
    expect(applied.rejected).toEqual([]);
    expect(findEntry(applied.doc, firstEntry.id)?.entry.bullets).toHaveLength(firstEntry.bullets.length + 1);
  });

  it('drops requirement ids that are not from the job; rejects unknown or missing claim citations', () => {
    const r = run([insert({ requirementIds: [REQ] })]);
    expect((r.operations[0] as { requirementIds: string[] }).requirementIds).toEqual([]);
    expect(run([insert({ claimIds: [FOREIGN] })]).rejected[0]?.reason).toBe('unknown_claim');
    expect(run([insert({ claimIds: [] })]).rejected[0]?.reason).toBe('no_supporting_claim');
  });

  it('rejects numbers that the cited claims do not contain', () => {
    expect(run([insert({ text: 'Maintained a benchmark across 30 datasets.' })]).rejected[0]?.reason).toBe(
      'unsupported_number',
    );
  });

  it('rejects unknown or locked targets', () => {
    expect(run([insert({ entryId: 'nope' })]).rejected[0]?.reason).toBe('target_not_found');
    expect(run([insert({ sectionId: 'nope' })]).rejected[0]?.reason).toBe('target_not_found');
    const locked = structuredClone(doc);
    locked.sections[0]!.entries[0]!.locked = true;
    expect(buildDraftOperations(locked, claims, [insert()], {}).rejected[0]?.reason).toBe('target_locked');
  });

  it('adds a supported project entry with cited bullets and no invented dates', () => {
    const { operations, rejected } = run([
      {
        op: 'addEntry',
        sectionId: 'sec-experience',
        afterEntryId: null,
        entry: {
          kind: 'project',
          title: 'Retrieval benchmark',
          description: [],
          items: [],
          bullets: [{ text: 'Open-source benchmark covering 12 datasets.', claimIds: [C1] }],
        },
        rationale: 'Substantiated personal project.',
        claimIds: [C1],
        requirementIds: [],
      },
    ]);
    expect(rejected).toEqual([]);
    const op = operations[0]!;
    if (op.op !== 'addEntry') throw new Error('unreachable');
    expect(op.entry.id).toMatch(/^ent-/);
    expect(op.entry.start).toBeUndefined();
    expect(op.entry.claimIds).toEqual([C1]);
    expect(op.entry.bullets[0]?.claimIds).toEqual([C1]);
    expect(applyOperations(doc, [op]).rejected).toEqual([]);
  });

  it('rejects an entry whose bullets cite no claim or invent numbers', () => {
    const entry = (bullets: Array<{ text: string; claimIds: string[] }>): DraftOperation => ({
      op: 'addEntry',
      sectionId: 'sec-experience',
      afterEntryId: null,
      entry: { kind: 'project', title: 'Benchmark', description: [], items: [], bullets },
      rationale: 'r',
      claimIds: [C1],
      requirementIds: [],
    });
    expect(run([entry([{ text: 'No citation.', claimIds: [] }])]).rejected[0]?.reason).toBe(
      'no_supporting_claim',
    );
    expect(run([entry([{ text: 'Covers 99 datasets.', claimIds: [C1] }])]).rejected[0]?.reason).toBe(
      'unsupported_number',
    );
  });

  it('removeBlock keeps its rationale; a second operation on the same block is dropped', () => {
    const { operations, rejected } = run([
      { op: 'removeBlock', blockId: bullet.id, rationale: 'Duplicated by another bullet.' },
      {
        op: 'replaceText',
        blockId: bullet.id,
        text: 'Rewritten.',
        rationale: 'r',
        claimIds: [C2],
        requirementIds: [],
      },
    ]);
    expect(operations.map((o) => o.op)).toEqual(['removeBlock']);
    expect(rejected.map((r) => r.reason)).toEqual(['duplicate_block']);
    expect(operations[0]?.rationale).toBe('Duplicated by another bullet.');
    expect(run([{ op: 'removeBlock', blockId: 'nope', rationale: 'r' }]).rejected[0]?.reason).toBe(
      'block_not_found',
    );
  });

  it('replaceText delegates to the existing guard (no change, numbers)', () => {
    const replace = (text: string): DraftOperation => ({
      op: 'replaceText',
      blockId: bullet.id,
      text,
      rationale: 'r',
      claimIds: [C2],
      requirementIds: [],
    });
    expect(run([replace(bullet.text)]).rejected[0]?.reason).toBe('no_change');
    expect(run([replace('Mentored 7 engineers across teams.')]).rejected[0]?.reason).toBe(
      'unsupported_number',
    );
    expect(run([replace('Mentored two engineers across teams.')]).operations).toHaveLength(1);
  });

  it('moveSection validates the section and index', () => {
    const sectionId = doc.sections[1]!.id;
    expect(
      run([{ op: 'moveSection', sectionId, toIndex: 0, rationale: 'Relevance.' }]).operations,
    ).toHaveLength(1);
    expect(
      run([{ op: 'moveSection', sectionId: 'nope', toIndex: 0, rationale: 'r' }]).rejected[0]?.reason,
    ).toBe('target_not_found');
    expect(run([{ op: 'moveSection', sectionId, toIndex: 99, rationale: 'r' }]).rejected[0]?.reason).toBe(
      'invalid_operation',
    );
  });
});
