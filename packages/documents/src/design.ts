import type {
  DocumentFont,
  ResumeDocument,
  ResumeSection,
  ResumeStyle,
  TemplateId,
} from '@resume-studio/domain';
import { styleWarnings } from '@resume-studio/domain';
import { sortedSections } from './traverse';

/**
 * Design atelier building blocks (SPEC 3.4, 13.1): pure, client-safe style helpers. Styles never touch content.
 * "ATS-safe" is never asserted here: `singleColumn` only marks templates that are single-column by construction;
 * a compatibility label appears only after a real export check (SPEC 13.1, 13.4).
 */

export interface TemplateInfo {
  id: TemplateId;
  name: string;
  tagline: string;
  singleColumn: boolean;
  /** Plain-language reading-order note shown next to the swatch. */
  parseNote: string;
  /** Suggested use, not a claim about any employer system. */
  suggestedFor: string;
}

export const TEMPLATE_CATALOG: readonly TemplateInfo[] = [
  {
    id: 'ledger',
    name: 'Ledger',
    tagline: 'Single column, highly readable',
    singleColumn: true,
    parseNote: 'Single reading order with selectable text. Run the export check to confirm.',
    suggestedFor: 'Online application forms and long careers',
  },
  {
    id: 'fieldnotes',
    name: 'Fieldnotes',
    tagline: 'Engineering, project emphasis',
    singleColumn: true,
    parseNote: 'Single reading order; the left rule on project entries is decorative only.',
    suggestedFor: 'Engineering and technical roles with projects',
  },
  {
    id: 'index',
    name: 'Index',
    tagline: 'Classic executive',
    singleColumn: true,
    parseNote: 'Single reading order with organisation-first entries.',
    suggestedFor: 'Senior and executive roles',
  },
  {
    id: 'contour',
    name: 'Contour',
    tagline: 'Two columns, side column for skills',
    singleColumn: false,
    parseNote:
      'Two columns: some parsers read the side column and the main column in a different order. Keep a single-column version for online forms.',
    suggestedFor: 'Sharing with people rather than online forms',
  },
];

export function templateInfo(id: TemplateId): TemplateInfo {
  return TEMPLATE_CATALOG.find((t) => t.id === id) ?? TEMPLATE_CATALOG[0]!;
}

/** Switches template and keeps every other token (accent, fonts, margins). Contour is the only two-column one. */
export function templateStyle(style: ResumeStyle, templateId: TemplateId): ResumeStyle {
  return { ...style, templateId, columns: templateId === 'contour' ? 2 : 1 };
}

export interface TypographyPair {
  id: string;
  name: string;
  heading: DocumentFont;
  body: DocumentFont;
}

/** Only allowlisted, embeddable fonts (SPEC 13.1). */
export const TYPOGRAPHY_PAIRS: readonly TypographyPair[] = [
  { id: 'editorial', name: 'Editorial', heading: 'source-serif-4', body: 'source-sans-3' },
  { id: 'plain-sans', name: 'Plain sans', heading: 'ibm-plex-sans', body: 'ibm-plex-sans' },
  { id: 'plex-mix', name: 'Plex serif and sans', heading: 'ibm-plex-serif', body: 'ibm-plex-sans' },
  { id: 'classic-serif', name: 'Classic serif', heading: 'source-serif-4', body: 'ibm-plex-serif' },
  { id: 'source-sans', name: 'Source sans', heading: 'source-sans-3', body: 'source-sans-3' },
];

export function applyTypographyPair(style: ResumeStyle, pairId: string): ResumeStyle {
  const p = TYPOGRAPHY_PAIRS.find((x) => x.id === pairId);
  return p ? { ...style, headingFont: p.heading, bodyFont: p.body } : style;
}

export function matchTypographyPair(style: ResumeStyle): string | null {
  return (
    TYPOGRAPHY_PAIRS.find((p) => p.heading === style.headingFont && p.body === style.bodyFont)?.id ?? null
  );
}

export interface Density {
  id: 'compact' | 'standard' | 'airy';
  name: string;
  lineHeight: number;
  sectionSpacingMm: number;
}

export const DENSITIES: readonly Density[] = [
  { id: 'compact', name: 'Compact', lineHeight: 1.2, sectionSpacingMm: 3.5 },
  { id: 'standard', name: 'Standard', lineHeight: 1.32, sectionSpacingMm: 5 },
  { id: 'airy', name: 'Airy', lineHeight: 1.42, sectionSpacingMm: 7.5 },
];

export function applyDensity(style: ResumeStyle, id: Density['id']): ResumeStyle {
  const d = DENSITIES.find((x) => x.id === id);
  return d ? { ...style, lineHeight: d.lineHeight, sectionSpacingMm: d.sectionSpacingMm } : style;
}

export function matchDensity(style: ResumeStyle): Density['id'] | null {
  return (
    DENSITIES.find(
      (d) =>
        Math.abs(d.lineHeight - style.lineHeight) < 0.005 &&
        Math.abs(d.sectionSpacingMm - style.sectionSpacingMm) < 0.05,
    )?.id ?? null
  );
}

/**
 * Warnings for design choices that reduce parseability or readability: the domain soft-range warnings plus
 * layout-specific ones. A local check, not a vendor ATS prediction.
 */
export function designParseWarnings(style: ResumeStyle): string[] {
  const w = [...styleWarnings(style)];
  if (style.templateId === 'contour') {
    w.push(
      'Contour is a two-column layout: some applicant tracking systems may read the side column and the main column in a different order.',
    );
  }
  if (style.fontSizePt < 9.5) w.push(`Body text at ${style.fontSizePt}pt is small and may extract poorly.`);
  if (style.headingCase === 'small-caps')
    w.push(
      'Small caps headings use font features; confirm in the export check that section headings extract as plain text.',
    );
  return [...new Set(w)];
}

export interface StyleTokenChange {
  token: string;
  before: unknown;
  after: unknown;
}

/** Token-level style diff (content and style diffs are separate, SPEC 13.2). */
export function styleDiff(before: ResumeStyle, after: ResumeStyle): StyleTokenChange[] {
  const out: StyleTokenChange[] = [];
  const keys = new Set<string>([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    if (k === 'marginsMm') {
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const x = before.marginsMm[side];
        const y = after.marginsMm[side];
        if (x !== y) out.push({ token: `marginsMm.${side}`, before: x, after: y });
      }
      continue;
    }
    const a = (before as Record<string, unknown>)[k];
    const b = (after as Record<string, unknown>)[k];
    if (a !== b) out.push({ token: k, before: a, after: b });
  }
  return out;
}

export interface SectionLayoutItem {
  id: string;
  hidden: boolean;
}

/**
 * Applies a section order and visibility layout to a resume (returns a copy). Unknown ids are ignored, sections
 * missing from the layout keep their relative order after the listed ones. Content of entries is never touched.
 */
export function applySectionLayout(
  doc: ResumeDocument,
  layout: readonly SectionLayoutItem[],
): ResumeDocument {
  const byId = new Map(doc.sections.map((s) => [s.id, s]));
  const listed = layout.map((l) => byId.get(l.id)).filter((s): s is ResumeSection => !!s);
  const listedIds = new Set(listed.map((s) => s.id));
  const rest = sortedSections(doc).filter((s) => !listedIds.has(s.id));
  const hiddenById = new Map(layout.map((l) => [l.id, l.hidden]));
  const sections = [...listed, ...rest].map((s, i) => ({
    ...s,
    order: i,
    hidden: hiddenById.get(s.id) ?? s.hidden,
  }));
  return { ...doc, sections };
}

/** The current layout (display order and visibility) of a resume. */
export function sectionLayoutOf(doc: ResumeDocument): SectionLayoutItem[] {
  return sortedSections(doc).map((s) => ({ id: s.id, hidden: s.hidden }));
}
