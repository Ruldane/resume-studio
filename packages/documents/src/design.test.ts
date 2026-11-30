import { DEFAULT_STYLE, ResumeStyle } from '@resume-studio/domain';
import { buildDemoResume } from '@resume-studio/test-fixtures';
import { describe, expect, it } from 'vitest';
import {
  applyDensity,
  applySectionLayout,
  applyTypographyPair,
  DENSITIES,
  designParseWarnings,
  sectionLayoutOf,
  styleDiff,
  TEMPLATE_CATALOG,
  TYPOGRAPHY_PAIRS,
  templateStyle,
} from './design';

describe('template catalog', () => {
  it('lists exactly the four SPEC 13.1 templates, three of them single-column', () => {
    expect(TEMPLATE_CATALOG.map((t) => t.id)).toEqual(['ledger', 'fieldnotes', 'index', 'contour']);
    expect(TEMPLATE_CATALOG.filter((t) => t.singleColumn).map((t) => t.id)).toEqual([
      'ledger',
      'fieldnotes',
      'index',
    ]);
    expect(TEMPLATE_CATALOG.find((t) => t.id === 'contour')?.singleColumn).toBe(false);
  });

  it('never claims ATS compatibility or a guarantee in a template note', () => {
    for (const t of TEMPLATE_CATALOG) expect(t.parseNote).not.toMatch(/guarantee|ATS[- ]safe/i);
  });

  it('templateStyle keeps content-independent tokens and sets the column count', () => {
    const s = templateStyle(DEFAULT_STYLE, 'contour');
    expect(s.templateId).toBe('contour');
    expect(s.columns).toBe(2);
    expect(templateStyle(s, 'ledger').columns).toBe(1);
    expect(templateStyle(s, 'ledger').accentColor).toBe(DEFAULT_STYLE.accentColor);
  });
});

describe('typography and density presets', () => {
  it('every pair and density yields a valid style', () => {
    for (const p of TYPOGRAPHY_PAIRS)
      expect(() => ResumeStyle.parse(applyTypographyPair(DEFAULT_STYLE, p.id))).not.toThrow();
    for (const d of DENSITIES)
      expect(() => ResumeStyle.parse(applyDensity(DEFAULT_STYLE, d.id))).not.toThrow();
  });

  it('density changes spacing tokens only', () => {
    const compact = applyDensity(DEFAULT_STYLE, 'compact');
    const airy = applyDensity(DEFAULT_STYLE, 'airy');
    expect(compact.lineHeight).toBeLessThan(airy.lineHeight);
    expect(compact.sectionSpacingMm).toBeLessThan(airy.sectionSpacingMm);
    expect(compact.templateId).toBe(DEFAULT_STYLE.templateId);
    expect(compact.fontSizePt).toBe(DEFAULT_STYLE.fontSizePt);
  });
});

describe('designParseWarnings', () => {
  it('is quiet for the default single-column design', () => {
    expect(designParseWarnings(DEFAULT_STYLE)).toEqual([]);
  });

  it('warns when a choice reduces parseability', () => {
    const w = designParseWarnings({
      ...DEFAULT_STYLE,
      templateId: 'contour',
      columns: 2,
      fontSizePt: 9,
      headingCase: 'small-caps',
    }).join(' ');
    expect(w).toMatch(/two-column/i);
    expect(w).toMatch(/9pt/);
    expect(w).toMatch(/small caps/i);
  });
});

describe('styleDiff', () => {
  it('lists only changed tokens with before and after', () => {
    const d = styleDiff(DEFAULT_STYLE, {
      ...DEFAULT_STYLE,
      accentColor: '#112233',
      marginsMm: { top: 20, right: 16, bottom: 16, left: 16 },
    });
    expect(d.map((x) => x.token).sort()).toEqual(['accentColor', 'marginsMm.top']);
    expect(d.find((x) => x.token === 'accentColor')).toMatchObject({ before: '#086B61', after: '#112233' });
  });
});

describe('section layout (order and visibility)', () => {
  it('reorders and hides sections without touching entries', () => {
    const doc = buildDemoResume();
    const layout = sectionLayoutOf(doc);
    expect(layout.length).toBeGreaterThan(2);
    const reordered = [layout[1]!, { ...layout[0]!, hidden: true }, ...layout.slice(2)];
    const out = applySectionLayout(doc, reordered);
    expect(out.sections.map((s) => s.id).slice(0, 2)).toEqual([layout[1]!.id, layout[0]!.id]);
    expect(out.sections.map((s) => s.order)).toEqual(out.sections.map((_, i) => i));
    expect(out.sections.find((s) => s.id === layout[0]!.id)!.hidden).toBe(true);
    for (const s of out.sections) expect(s.entries).toEqual(doc.sections.find((o) => o.id === s.id)!.entries);
    // The input is not mutated, unknown ids are ignored and omitted sections keep their place after the listed ones.
    expect(doc.sections.some((s) => s.hidden)).toBe(false);
    const partial = applySectionLayout(doc, [{ id: 'nope', hidden: true }, layout[2]!]);
    expect(partial.sections[0]!.id).toBe(layout[2]!.id);
    expect(partial.sections).toHaveLength(doc.sections.length);
  });
});
