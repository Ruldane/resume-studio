import { DomainError } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import {
  assertUniqueIds,
  createLetterFromResume,
  findBlock,
  findDuplicateIds,
  findEntry,
  findSection,
  listBlocks,
  newLocalId,
  validateDocument,
} from './index';

describe('listBlocks', () => {
  it('lists headline, summary and entry blocks with containers and paths in document order', () => {
    const doc = buildDemoResume();
    const blocks = listBlocks(doc);
    expect(blocks).toHaveLength(20);
    expect(blocks[0]).toMatchObject({ container: { area: 'headline' }, path: '/headline', index: 0 });
    expect(blocks[1]).toMatchObject({ container: { area: 'summary' }, path: '/summary/0' });
    expect(blocks[2]).toMatchObject({
      container: { area: 'entry', sectionId: 'sec-experience', entryId: 'exp-harbourline', field: 'bullets' },
      sectionId: 'sec-experience',
      entryId: 'exp-harbourline',
      path: '/sections/0/entries/0/bullets/0',
    });
    const edu = blocks.find((b) => b.entryId === 'edu-bsc')!;
    expect(edu.container).toEqual({
      area: 'entry',
      sectionId: 'sec-education',
      entryId: 'edu-bsc',
      field: 'description',
    });
    expect(edu.path).toBe('/sections/3/entries/0/description/0');
  });

  it('lists letter body blocks', () => {
    const letter = createLetterFromResume(buildDemoResume());
    const blocks = listBlocks(letter);
    expect(blocks.length).toBe(letter.body.length);
    expect(blocks.every((b) => b.container.area === 'letter_body')).toBe(true);
    expect(blocks[1]!.path).toBe('/body/1');
  });

  it('computes effective lock from block, entry and section', () => {
    const doc = buildDemoResume();
    doc.sections[0]!.entries[1]!.locked = true;
    doc.sections[1]!.locked = true;
    const byEntry = (id: string) => listBlocks(doc).filter((b) => b.entryId === id);
    expect(byEntry('exp-harbourline').every((b) => !b.effectiveLocked)).toBe(true);
    expect(byEntry('exp-ledgerly').every((b) => b.effectiveLocked)).toBe(true);
    expect(byEntry('prj-quarry').every((b) => b.effectiveLocked)).toBe(true);
  });
});

describe('find helpers', () => {
  const doc = buildDemoResume();
  it('finds blocks, entries and sections by id', () => {
    expect(findBlock(doc, 'blk-002')?.container).toEqual({ area: 'summary' });
    expect(findBlock(doc, 'nope')).toBeUndefined();
    expect(findEntry(doc, 'prj-quarry')).toMatchObject({
      sectionIndex: 1,
      entryIndex: 0,
      effectiveLocked: false,
    });
    expect(findEntry(doc, 'nope')).toBeUndefined();
    expect(findSection(doc, 'sec-skills')?.index).toBe(2);
    expect(findSection(createLetterFromResume(doc), 'sec-skills')).toBeUndefined();
  });
});

describe('id uniqueness', () => {
  it('accepts the demo resume', () => {
    expect(() => assertUniqueIds(buildDemoResume())).not.toThrow();
  });

  it('rejects duplicate ids across blocks, entries and sections', () => {
    const doc = buildDemoResume();
    doc.sections[0]!.entries[0]!.bullets[1]!.id = 'blk-002';
    doc.sections[1]!.entries[0]!.id = 'sec-skills';
    expect(findDuplicateIds(doc).sort()).toEqual(['blk-002', 'sec-skills']);
    expect(() => assertUniqueIds(doc)).toThrow(DomainError);
    expect(() => validateDocument(doc)).toThrow(/Duplicate document ids/);
  });

  it('validateDocument rejects schema violations', () => {
    const doc = buildDemoResume();
    doc.style.fontSizePt = 30;
    expect(() => validateDocument(doc)).toThrow(DomainError);
  });
});

describe('newLocalId', () => {
  it('generates distinct ids matching the LocalId pattern', () => {
    const ids = new Set(Array.from({ length: 500 }, () => newLocalId('blk')));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^blk-[0-9a-f]{12}$/);
  });

  it('rejects unsafe prefixes', () => {
    expect(() => newLocalId('bad prefix')).toThrow();
    expect(() => newLocalId('')).toThrow();
  });
});
