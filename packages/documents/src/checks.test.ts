import { buildDemoResume } from '@resume-studio/test-fixtures';
import { describe, expect, it } from 'vitest';
import { createLetterFromResume } from './create';
import { checkDocument, hasBlockingFindings } from './checks';

const codes = (doc: Parameters<typeof checkDocument>[0]) => checkDocument(doc).map((f) => f.code);

describe('checkDocument (deterministic structural checks)', () => {
  it('reports no blockers for the complete demo resume', () => {
    const findings = checkDocument(buildDemoResume());
    expect(findings.filter((f) => f.severity === 'blocker')).toEqual([]);
    expect(hasBlockingFindings(findings)).toBe(false);
  });

  it('blocks when a draft prompt placeholder remains', () => {
    const doc = buildDemoResume();
    doc.summary[0]!.text = '[Draft prompt] Describe your strongest relevant project.';
    const f = checkDocument(doc).find((x) => x.code === 'draft_prompt_remaining');
    expect(f).toMatchObject({ severity: 'blocker', blockId: doc.summary[0]!.id });
    expect(hasBlockingFindings(checkDocument(doc))).toBe(true);
  });

  it('blocks a missing full name and warns when there is no email or phone', () => {
    const doc = buildDemoResume();
    doc.header.fullName = '  ';
    doc.header.email = undefined;
    doc.header.phone = undefined;
    expect(codes(doc)).toEqual(expect.arrayContaining(['missing_name', 'missing_contact']));
    expect(checkDocument(doc).find((f) => f.code === 'missing_name')?.severity).toBe('blocker');
  });

  it('flags an end date before the start date', () => {
    const doc = buildDemoResume();
    const e = doc.sections[0]!.entries[1]!;
    e.start = { precision: 'month', year: 2021, month: 5 };
    e.end = { precision: 'month', year: 2020, month: 1 };
    const f = checkDocument(doc).find((x) => x.code === 'date_order');
    expect(f).toMatchObject({ severity: 'warning', entryId: e.id });
  });

  it('does not flag same-year ranges with year precision', () => {
    const doc = buildDemoResume();
    const e = doc.sections[1]!.entries[1]!; // 2024–2024 hackathon
    expect(checkDocument(doc).some((f) => f.code === 'date_order' && f.entryId === e.id)).toBe(false);
  });

  it('warns about experience without a start date, empty points and duplicated points', () => {
    const doc = buildDemoResume();
    const e = doc.sections[0]!.entries[0]!;
    e.start = undefined;
    e.bullets[1]!.text = '   ';
    e.bullets[2]!.text = e.bullets[0]!.text;
    const c = codes(doc);
    expect(c).toEqual(expect.arrayContaining(['missing_start_date', 'empty_block', 'duplicate_text']));
  });

  it('ignores hidden sections', () => {
    const doc = buildDemoResume();
    doc.sections[0]!.hidden = true;
    doc.sections[0]!.entries[0]!.start = undefined;
    expect(codes(doc)).not.toContain('missing_start_date');
  });

  it('notes visible empty sections and non-https links', () => {
    const doc = buildDemoResume();
    doc.sections[4]!.entries = [];
    doc.header.links[0]!.url = 'http://example.com/avery';
    const c = codes(doc);
    expect(c).toContain('empty_section');
    expect(c).toContain('insecure_link');
  });

  it('detects untouched draft prompts in a generated letter', () => {
    const letter = createLetterFromResume(buildDemoResume(), { company: 'Example Co (fictional)' });
    const f = checkDocument(letter);
    expect(f.some((x) => x.code === 'draft_prompt_remaining')).toBe(true);
    expect(hasBlockingFindings(f)).toBe(true);
  });

  it('gives each finding a stable id', () => {
    const doc = buildDemoResume();
    doc.summary[0]!.text = '';
    const a = checkDocument(doc).map((f) => f.id);
    const b = checkDocument(doc).map((f) => f.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(a.length);
  });
});
