import { DomainError } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import {
  addBlock,
  addBullet,
  addEntry,
  addSection,
  canonicalJson,
  createLetterFromResume,
  findBlock,
  findEntry,
  moveBlock,
  moveEntry,
  moveSection,
  moveSectionTo,
  removeBlock,
  removeEntry,
  removeSection,
  renameSection,
  setLocked,
  sortedSections,
  toggleSectionHidden,
  updateBlockText,
  updateEntryFields,
  updateHeader,
  updateLetterFields,
} from './index';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof DomainError ? e.code : 'other';
  }
  return 'none';
};

describe('manual edit helpers', () => {
  it('updateBlockText is pure and validates', () => {
    const base = buildDemoResume();
    const snapshot = canonicalJson(base);
    const next = updateBlockText(base, 'blk-002', 'New summary.');
    expect(next.summary[0]!.text).toBe('New summary.');
    expect(canonicalJson(base)).toBe(snapshot);
    expect(code(() => updateBlockText(base, 'missing', 'x'))).toBe('not_found');
    expect(code(() => updateBlockText(base, 'blk-002', 'x'.repeat(4001)))).toBe('validation_failed');
  });

  it('blocks edits to locked content until unlocked', () => {
    let doc = setLocked(buildDemoResume(), { kind: 'entry', id: 'exp-harbourline' }, true);
    expect(code(() => updateBlockText(doc, 'blk-003', 'x'))).toBe('policy_blocked');
    expect(code(() => removeBlock(doc, 'blk-003'))).toBe('policy_blocked');
    expect(code(() => addBullet(doc, 'sec-experience', 'exp-harbourline'))).toBe('policy_blocked');
    expect(code(() => updateEntryFields(doc, 'exp-harbourline', { title: 'Staff Engineer' }))).toBe(
      'policy_blocked',
    );
    doc = setLocked(doc, { kind: 'section', id: 'sec-skills' }, true);
    expect(code(() => renameSection(doc, 'sec-skills', 'Tools'))).toBe('policy_blocked');
    expect(code(() => toggleSectionHidden(doc, 'sec-skills'))).toBe('policy_blocked');
    expect(code(() => moveSection(doc, 'sec-skills', 'up'))).toBe('policy_blocked');
    expect(code(() => addEntry(doc, 'sec-skills'))).toBe('policy_blocked');
    doc = setLocked(doc, { kind: 'entry', id: 'exp-harbourline' }, false);
    expect(updateBlockText(doc, 'blk-003', 'Unlocked edit').sections[0]!.entries[0]!.bullets[0]!.text).toBe(
      'Unlocked edit',
    );
    const blockLocked = setLocked(doc, { kind: 'block', id: 'blk-004' }, true);
    expect(code(() => moveBlock(blockLocked, 'blk-004', 'up'))).toBe('policy_blocked');
  });

  it('addBullet / addBlock insert new blocks with fresh unique ids', () => {
    const base = buildDemoResume();
    const { doc, id } = addBullet(base, 'sec-experience', 'exp-harbourline', 'blk-003', 'Draft');
    expect(id).toMatch(/^blk-[0-9a-f]{12}$/);
    const bullets = findEntry(doc, 'exp-harbourline')!.entry.bullets;
    expect(bullets[1]).toMatchObject({ id, kind: 'bullet', text: 'Draft', locked: false });
    const end = addBullet(doc, 'sec-experience', 'exp-harbourline');
    expect(findEntry(end.doc, 'exp-harbourline')!.entry.bullets.at(-1)!.id).toBe(end.id);
    const first = addBlock(doc, { area: 'summary' }, { afterBlockId: null });
    expect(first.doc.summary[0]).toMatchObject({ id: first.id, kind: 'paragraph', text: '' });
    expect(code(() => addBullet(base, 'sec-experience', 'missing'))).toBe('not_found');
  });

  it('removeBlock removes list blocks and clears the headline', () => {
    const base = buildDemoResume();
    expect(findBlock(removeBlock(base, 'blk-004'), 'blk-004')).toBeUndefined();
    expect(removeBlock(base, 'blk-001').headline).toBeNull();
  });

  it('moveBlock and moveEntry swap neighbours and no-op at the edges', () => {
    const base = buildDemoResume();
    const ids = (d: typeof base) => findEntry(d, 'exp-harbourline')!.entry.bullets.map((b) => b.id);
    expect(ids(moveBlock(base, 'blk-004', 'up')).slice(0, 2)).toEqual(['blk-004', 'blk-003']);
    expect(ids(moveBlock(base, 'blk-003', 'up'))).toEqual(ids(base));
    expect(code(() => moveBlock(base, 'blk-001', 'down'))).toBe('bad_request');
    const moved = moveEntry(base, 'exp-northwind', 'up');
    expect(moved.sections[0]!.entries.map((e) => e.id)).toEqual([
      'exp-harbourline',
      'exp-northwind',
      'exp-ledgerly',
    ]);
  });

  it('moveSection / moveSectionTo renumber order', () => {
    const base = buildDemoResume();
    const up = moveSection(base, 'sec-projects', 'up');
    expect(
      sortedSections(up)
        .map((s) => s.id)
        .slice(0, 2),
    ).toEqual(['sec-projects', 'sec-experience']);
    expect(up.sections.map((s) => s.order)).toEqual([0, 1, 2, 3, 4, 5]);
    const last = moveSectionTo(base, 'sec-experience', 5);
    expect(last.sections.at(-1)).toMatchObject({ id: 'sec-experience', order: 5 });
    expect(code(() => moveSectionTo(base, 'sec-experience', 6))).toBe('bad_request');
  });

  it('updateEntryFields replaces list items, trimming and dropping empty ones', () => {
    const next = updateEntryFields(buildDemoResume(), 'sk-lang', { items: [' Python ', '', 'Rust'] });
    expect(findEntry(next, 'sk-lang')!.entry.items).toEqual(['Python', 'Rust']);
  });

  it('updateEntryFields validates partial dates and clears fields', () => {
    const base = buildDemoResume();
    const next = updateEntryFields(base, 'exp-ledgerly', {
      title: 'Backend Engineer',
      location: null,
      start: { precision: 'year', year: 2018 },
      end: null,
    });
    const e = findEntry(next, 'exp-ledgerly')!.entry;
    expect(e.location).toBeUndefined();
    expect(e.start).toEqual({ precision: 'year', year: 2018 });
    expect(e.end).toBeNull();
    const noEnd = updateEntryFields(base, 'exp-ledgerly', { end: undefined });
    expect('end' in findEntry(noEnd, 'exp-ledgerly')!.entry).toBe(false);
    // Day precision without a day would invent nothing — it is rejected.
    expect(
      code(() =>
        updateEntryFields(base, 'exp-ledgerly', { start: { precision: 'day', year: 2018, month: 1 } }),
      ),
    ).toBe('validation_failed');
    expect(
      code(() =>
        updateEntryFields(base, 'exp-ledgerly', { start: { precision: 'year', year: 2018, month: 3 } }),
      ),
    ).toBe('validation_failed');
    expect(code(() => updateEntryFields(base, 'prj-quarry', { url: 'javascript:alert(1)' }))).toBe(
      'validation_failed',
    );
  });

  it('updateHeader edits resume header and letter sender', () => {
    const base = buildDemoResume();
    const next = updateHeader(base, { email: null, location: 'Bath, United Kingdom' });
    expect(next.header.email).toBeUndefined();
    expect(next.header.location).toBe('Bath, United Kingdom');
    expect(code(() => updateHeader(base, { fullName: '' }))).toBe('validation_failed');
    const letter = updateHeader(createLetterFromResume(base), { phone: null });
    expect(letter.sender.phone).toBeUndefined();
    const fields = updateLetterFields(letter, { salutation: 'Dear Dr Example,', date: '1 December 2026' });
    expect(fields).toMatchObject({ salutation: 'Dear Dr Example,', date: '1 December 2026' });
  });

  it('addSection, addEntry, renameSection, toggleSectionHidden, removeEntry, removeSection', () => {
    const base = buildDemoResume();
    const s = addSection(base, 'publications', 'Publications');
    expect(s.doc.sections.at(-1)).toMatchObject({ id: s.id, order: 6, entries: [] });
    const e = addEntry(s.doc, s.id);
    expect(findEntry(e.doc, e.id)!.entry).toMatchObject({ kind: 'publication', title: '' });
    const first = addEntry(base, 'sec-experience', undefined, null);
    expect(first.doc.sections[0]!.entries[0]!.id).toBe(first.id);
    expect(first.doc.sections[0]!.entries[0]!.kind).toBe('experience');
    expect(renameSection(base, 'sec-projects', '  Projects ').sections[1]!.label).toBe('Projects');
    expect(code(() => renameSection(base, 'sec-projects', '  '))).toBe('validation_failed');
    expect(toggleSectionHidden(base, 'sec-certs').sections[4]!.hidden).toBe(true);
    expect(toggleSectionHidden(base, 'sec-certs', false).sections[4]!.hidden).toBe(false);
    expect(findEntry(removeEntry(base, 'cert-aws'), 'cert-aws')).toBeUndefined();
    const removed = removeSection(base, 'sec-projects');
    expect(removed.sections.map((x) => x.order)).toEqual([0, 1, 2, 3, 4]);
    expect(code(() => addSection(createLetterFromResume(base) as never, 'custom', 'X'))).toBe('bad_request');
  });
});
