import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { createLetterFromResume, diffDocuments, diffWords, type WordSegment } from './index';

const join = (segs: WordSegment[], keep: 'before' | 'after') =>
  segs
    .filter((s) => s.op === 'equal' || s.op === (keep === 'before' ? 'delete' : 'insert'))
    .map((s) => s.text)
    .join('');

describe('diffWords', () => {
  it('produces word-level insert/delete segments', () => {
    const segs = diffWords(
      'Built AI solutions for clients',
      'Built RAG retrieval solutions for logistics clients',
    );
    expect(segs).toEqual([
      { op: 'equal', text: 'Built ' },
      { op: 'delete', text: 'AI ' },
      { op: 'insert', text: 'RAG retrieval ' },
      { op: 'equal', text: 'solutions for ' },
      { op: 'insert', text: 'logistics ' },
      { op: 'equal', text: 'clients' },
    ]);
  });

  it('round-trips before and after text', () => {
    const pairs: Array<[string, string]> = [
      ['', 'new text'],
      ['old text', ''],
      ['a  b\tc', 'a b c d'],
      ['same', 'same'],
      ['Reduced p95 latency from 820 ms to 190 ms.', 'Reduced p95 latency to 190 ms in production.'],
    ];
    for (const [before, after] of pairs) {
      const segs = diffWords(before, after);
      expect(join(segs, 'before')).toBe(before);
      expect(join(segs, 'after')).toBe(after);
    }
    expect(diffWords('', '')).toEqual([]);
  });
});

describe('diffDocuments', () => {
  it('reports no changes for identical documents', () => {
    const d = diffDocuments(buildDemoResume(), buildDemoResume());
    expect(d).toEqual({ contentChanges: [], styleChanges: [], hasChanges: false });
  });

  it('separates content and style changes', () => {
    const before = buildDemoResume();
    // structuredClone: the fixture shallow-copies DEFAULT_STYLE, so nested marginsMm is shared.
    const after = structuredClone(buildDemoResume());
    after.style.fontSizePt = 11;
    after.style.marginsMm.left = 20;
    after.sections[0]!.entries[0]!.bullets[0]!.text = 'Designed a service.';
    const d = diffDocuments(before, after);
    expect(d.styleChanges).toEqual([
      { type: 'style_token_changed', token: 'fontSizePt', before: 10.5, after: 11 },
      { type: 'style_token_changed', token: 'marginsMm.left', before: 16, after: 20 },
    ]);
    expect(d.contentChanges).toHaveLength(1);
    expect(d.contentChanges[0]).toMatchObject({
      type: 'block_text_changed',
      blockId: 'blk-003',
      after: 'Designed a service.',
    });
  });

  it('detects block add/remove/move and header changes', () => {
    const before = buildDemoResume();
    const after = buildDemoResume();
    after.header.email = 'new@example.com';
    const bullets = after.sections[0]!.entries[0]!.bullets;
    const [moved] = bullets.splice(4, 1); // blk-007 to the top
    bullets.unshift(moved!);
    bullets.splice(2, 1); // remove blk-004 (now at index 2)
    bullets.push({
      id: 'blk-new',
      kind: 'bullet',
      text: 'Added bullet',
      claimIds: [],
      requirementIds: [],
      locked: false,
    });
    // move a block across entries
    const [cross] = after.sections[0]!.entries[1]!.bullets.splice(0, 1); // blk-008
    after.sections[0]!.entries[2]!.bullets.push(cross!);

    const d = diffDocuments(before, after);
    const types = d.contentChanges.map(
      (c) => `${c.type}:${'blockId' in c ? c.blockId : 'field' in c ? c.field : ''}`,
    );
    expect(types).toEqual([
      'header_field_changed:header.email',
      'block_moved:blk-007',
      'block_added:blk-new',
      'block_moved:blk-008',
      'block_removed:blk-004',
    ]);
  });

  it('detects entry add/remove/move/field changes and section reorder/rename/hide', () => {
    const before = buildDemoResume();
    const after = buildDemoResume();
    // Section changes
    after.sections[2]!.order = -1; // skills first
    after.sections[1]!.label = 'Projects';
    after.sections[4]!.hidden = true;
    // Entry changes
    const exp = after.sections[0]!.entries;
    [exp[0], exp[1]] = [exp[1]!, exp[0]!];
    exp[0]!.title = 'Backend Engineer II';
    exp[0]!.end = null;
    after.sections[1]!.entries.splice(1, 1); // remove prj-routing
    after.sections[4]!.entries.push({
      id: 'cert-new',
      kind: 'certification',
      title: 'New cert',
      description: [],
      bullets: [],
      items: [],
      claimIds: [],
      locked: false,
    });
    const d = diffDocuments(before, after);
    const c = d.contentChanges;
    expect(c.find((x) => x.type === 'section_reordered')).toMatchObject({
      sectionId: 'sec-skills',
      fromIndex: 2,
      toIndex: 0,
    });
    expect(c.filter((x) => x.type === 'section_reordered')).toHaveLength(1);
    expect(c).toContainEqual({
      type: 'section_renamed',
      sectionId: 'sec-projects',
      before: 'Selected projects',
      after: 'Projects',
    });
    expect(c).toContainEqual({ type: 'section_hidden_changed', sectionId: 'sec-certs', hidden: true });
    expect(c).toContainEqual(expect.objectContaining({ type: 'entry_removed', entryId: 'prj-routing' }));
    expect(c).toContainEqual(
      expect.objectContaining({ type: 'entry_added', entryId: 'cert-new', sectionId: 'sec-certs' }),
    );
    const moves = c.filter((x) => x.type === 'entry_moved');
    // Swapping two adjacent entries is reported as a single move (the minimal edit).
    expect(moves).toHaveLength(1);
    expect(['exp-ledgerly', 'exp-harbourline']).toContain((moves[0] as { entryId: string }).entryId);
    expect(c).toContainEqual({
      type: 'entry_field_changed',
      entryId: 'exp-ledgerly',
      field: 'title',
      before: 'Backend Engineer',
      after: 'Backend Engineer II',
    });
    expect(c).toContainEqual(
      expect.objectContaining({
        type: 'entry_field_changed',
        entryId: 'exp-ledgerly',
        field: 'end',
        after: null,
      }),
    );
    expect(c).toContainEqual(expect.objectContaining({ type: 'block_removed', blockId: 'blk-018' }));
  });

  it('is deterministic', () => {
    const before = buildDemoResume();
    const after = buildDemoResume();
    after.sections.reverse();
    after.summary[0]!.text = 'Short summary.';
    expect(JSON.stringify(diffDocuments(before, after))).toBe(JSON.stringify(diffDocuments(before, after)));
  });

  it('diffs letters and refuses mixed kinds', () => {
    const resume = buildDemoResume();
    const a = createLetterFromResume(resume, { company: 'Example Co' });
    const b = structuredClone(a);
    b.salutation = 'Dear Ms Example,';
    b.body[0]!.text = 'I am applying for the role.';
    const d = diffDocuments(a, b);
    expect(d.contentChanges.map((c) => c.type)).toEqual(['header_field_changed', 'block_text_changed']);
    expect(() => diffDocuments(resume, a)).toThrow();
  });
});
