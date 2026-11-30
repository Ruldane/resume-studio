import type { DocumentFont, ResumeStyle, TemplateId } from '@resume-studio/domain';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { FONT_INFO } from './fonts';

/**
 * Deterministic design reconstruction from an existing resume PDF (SPEC 13.2, P1). Reads only layout hints that PDF
 * text metadata exposes: page size, text bounding extents, column gutters, font sizes and (embedded) font names,
 * line spacing, heading case and text colours. It never executes the PDF and never reads content for its own sake.
 * The result is a *proposal*: every token carries a confidence and anything that cannot be reconstructed is listed.
 * No pixel-perfect claim is made, and the original file is never modified.
 */

export type Confidence = 'high' | 'medium' | 'low';

export interface DesignToken {
  token: string;
  value: unknown;
  confidence: Confidence;
  note: string;
}

export interface DesignProfile {
  extractorVersion: string;
  pages: number;
  page: { widthPt: number; heightPt: number; paper: ResumeStyle['paper'] | 'other' };
  /** Text extents (not the true page margins) in millimetres; the real margin can only be larger. */
  textExtentsMm: { top: number; right: number; bottom: number; left: number };
  columns: 1 | 2;
  body: { sizePt: number; generic: 'serif' | 'sans-serif' | 'unknown' };
  heading: { sizePt: number; generic: 'serif' | 'sans-serif' | 'unknown' };
  largestSizePt: number;
  lineHeightRatio: number | null;
  headerAlign: 'left' | 'center';
  headingCase: 'upper' | 'title' | null;
  pageNumbers: boolean;
  embeddedFonts: string[];
  accentColor: string | null;
}

export interface ReconstructionReport {
  profile: DesignProfile;
  /** Style tokens that can be proposed (never applied silently). */
  proposedStyle: Partial<ResumeStyle>;
  closestTemplate: { id: TemplateId; confidence: Confidence; reason: string };
  tokens: DesignToken[];
  /** Everything that could not be reconstructed, in plain language. */
  unsupported: string[];
  warnings: string[];
}

export const RECONSTRUCT_VERSION = 'reconstruct/1';

const PT_PER_MM = 72 / 25.4;
const mm = (pt: number) => Math.round((pt / PT_PER_MM) * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

function paperOf(w: number, h: number): ReconstructionReport['profile']['page']['paper'] {
  const near = (a: number, b: number) => Math.abs(a - b) < 4;
  if (near(w, 595.3) && near(h, 841.9)) return 'A4';
  if (near(w, 612) && near(h, 792)) return 'Letter';
  return 'other';
}

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
  generic: 'serif' | 'sans-serif' | 'unknown';
  page: number;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))]!;
}

function genericOf(family: string | undefined): Item['generic'] {
  if (!family) return 'unknown';
  if (/sans/i.test(family)) return 'sans-serif';
  if (/serif/i.test(family)) return 'serif';
  return 'unknown';
}

/** Embedded font names from the file's font dictionaries (subset prefixes removed). Names only, no outlines. */
export function embeddedFontNames(bytes: Uint8Array): string[] {
  const s = new TextDecoder('latin1').decode(bytes);
  const names = new Set<string>();
  for (const m of s.matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([A-Za-z0-9_+-]{2,80})/g)) names.add(m[1]!);
  return [...names].slice(0, 24);
}

/** Maps a PDF font name onto the licensed allowlist, or null when it is not one of ours. */
export function allowlistedFont(name: string): DocumentFont | null {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (n.includes('sourceserif')) return 'source-serif-4';
  if (n.includes('sourcesans')) return 'source-sans-3';
  if (n.includes('plexserif')) return 'ibm-plex-serif';
  if (n.includes('plexsans')) return 'ibm-plex-sans';
  return null;
}

function pickFamily(
  generic: Item['generic'],
  embedded: string[],
): { font: DocumentFont; confidence: Confidence; note: string } {
  const known = embedded
    .map((n) => ({ n, f: allowlistedFont(n) }))
    .filter((x): x is { n: string; f: DocumentFont } => x.f !== null);
  const wanted = generic === 'unknown' ? undefined : generic;
  const match = known.find((k) => !wanted || FONT_INFO[k.f].generic === wanted);
  if (match)
    return { font: match.f, confidence: 'high', note: `Embedded font ${match.n} is in the allowlist.` };
  const original = embedded[0]
    ? `The original uses ${embedded.slice(0, 3).join(', ')}, which is not an allowlisted font`
    : 'No font names were readable';
  const font: DocumentFont = wanted === 'serif' ? 'source-serif-4' : 'source-sans-3';
  return {
    font,
    confidence: 'low',
    note: `${original}; the closest ${wanted ?? 'sans-serif'} allowlisted font is proposed.`,
  };
}

/** Finds a vertical gutter that no text crosses, with substantial text on both sides (a two-column page). */
function detectTwoColumns(items: Item[], pageW: number): boolean {
  const body = items.filter((i) => i.str.trim().length > 0);
  if (body.length < 12) return false;
  const lo = pageW * 0.2;
  const hi = pageW * 0.8;
  // Sweep candidate gutter positions across the middle of the page; a gutter is free of any text run.
  const step = pageW / 200;
  let runStart: number | null = null;
  for (let x = lo; x <= hi + step; x += step) {
    const crossed = x <= hi && body.some((i) => i.x < x && i.x + i.w > x);
    if (!crossed && x <= hi) {
      runStart ??= x;
      continue;
    }
    if (runStart !== null) {
      const g0 = runStart;
      const g1 = x - step;
      runStart = null;
      if (g1 - g0 < pageW * 0.015) continue;
      const left = body.filter((i) => i.x + i.w <= g0 + 0.5);
      const right = body.filter((i) => i.x >= g1 - 0.5);
      const leftMax = Math.max(0, ...left.map((i) => i.x + i.w)) - Math.min(...left.map((i) => i.x), pageW);
      const rightMax =
        Math.max(0, ...right.map((i) => i.x + i.w)) - Math.min(...right.map((i) => i.x), pageW);
      if (
        left.length >= body.length * 0.15 &&
        right.length >= body.length * 0.15 &&
        leftMax >= pageW * 0.18 &&
        rightMax >= pageW * 0.18
      )
        return true;
    }
  }
  return false;
}

function luma(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}
function chroma(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return Math.max(...c) - Math.min(...c);
}

export async function reconstructDesign(bytes: Uint8Array): Promise<ReconstructionReport> {
  const pdfjs = await getResolvedPDFJS();
  const pdf = await getDocumentProxy(bytes.slice());
  const numPages = pdf.numPages;
  const items: Item[] = [];
  const colorChars = new Map<string, number>();
  let width = 0;
  let height = 0;
  try {
    const pages = Math.min(pdf.numPages, 6);
    for (let p = 1; p <= pages; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      if (p === 1) {
        width = vp.width;
        height = vp.height;
      }
      const tc = await page.getTextContent();
      for (const raw of tc.items) {
        if (!('str' in raw) || !raw.str.trim()) continue;
        const t = raw.transform as number[];
        const size = Math.hypot(t[2]!, t[3]!);
        items.push({
          str: raw.str,
          x: t[4]!,
          y: vp.height - t[5]!, // top-down
          w: raw.width,
          size,
          generic: genericOf(tc.styles[raw.fontName]?.fontFamily),
          page: p,
        });
      }
      // Text colours: track the fill colour while glyphs are shown.
      const ol = await page.getOperatorList();
      const stack: string[] = [];
      let fill = '#000000';
      for (let k = 0; k < ol.fnArray.length; k++) {
        const fn = ol.fnArray[k];
        if (fn === pdfjs.OPS.save) stack.push(fill);
        else if (fn === pdfjs.OPS.restore) fill = stack.pop() ?? fill;
        else if (fn === pdfjs.OPS.setFillRGBColor) {
          const a = ol.argsArray[k] as unknown[];
          if (typeof a?.[0] === 'string' && /^#[0-9a-f]{6}$/i.test(a[0])) fill = a[0].toUpperCase();
        } else if (fn === pdfjs.OPS.showText) {
          const glyphs = (ol.argsArray[k] as unknown[][])?.[0];
          if (Array.isArray(glyphs)) colorChars.set(fill, (colorChars.get(fill) ?? 0) + glyphs.length);
        }
      }
    }
  } finally {
    await pdf.loadingTask.destroy();
  }

  const unsupported: string[] = [];
  const warnings: string[] = [];
  const tokens: DesignToken[] = [];
  const proposed: Partial<ResumeStyle> = {};
  const embedded = embeddedFontNames(bytes);

  if (items.length === 0 || width === 0) {
    return {
      profile: {
        extractorVersion: RECONSTRUCT_VERSION,
        pages: numPages,
        page: { widthPt: width, heightPt: height, paper: 'other' },
        textExtentsMm: { top: 0, right: 0, bottom: 0, left: 0 },
        columns: 1,
        body: { sizePt: 0, generic: 'unknown' },
        heading: { sizePt: 0, generic: 'unknown' },
        largestSizePt: 0,
        lineHeightRatio: null,
        headerAlign: 'left',
        headingCase: null,
        pageNumbers: false,
        embeddedFonts: embedded,
        accentColor: null,
      },
      proposedStyle: {},
      closestTemplate: { id: 'ledger', confidence: 'low', reason: 'No selectable text was found.' },
      tokens: [],
      unsupported: ['This PDF has no selectable text (it may be a scan). Nothing could be reconstructed.'],
      warnings: [],
    };
  }

  const first = items.filter((i) => i.page === 1);
  const paper = paperOf(width, height);
  if (paper === 'other') {
    unsupported.push(
      `Page size ${mm(width)} x ${mm(height)} mm is neither A4 nor US Letter; Resume Studio supports those two.`,
    );
  } else {
    proposed.paper = paper;
    tokens.push({ token: 'paper', value: paper, confidence: 'high', note: 'Read from the page size.' });
  }

  // Margins: text extents of the first page, excluding a trailing page-number line.
  const pageNumberRe = /^(page\s+)?\d+(\s*(of|\/)\s*\d+)?$/i;
  const numberItems = items.filter((i) => pageNumberRe.test(i.str.trim()) && i.y > height * 0.9);
  const pageNumbers = numberItems.length > 0;
  const body1 = first.filter((i) => !numberItems.includes(i));
  const extents = {
    left: Math.min(...body1.map((i) => i.x)),
    right: width - Math.max(...body1.map((i) => i.x + i.w)),
    top: Math.min(...body1.map((i) => i.y - i.size)),
    bottom: height - Math.max(...body1.map((i) => i.y)),
  };
  const textExtentsMm = {
    top: mm(extents.top),
    right: mm(extents.right),
    bottom: mm(extents.bottom),
    left: mm(extents.left),
  };
  const margin = (v: number) => clamp(Math.round(v), 8, 40);
  const m = {
    top: margin(textExtentsMm.top),
    right: margin(Math.min(textExtentsMm.right, textExtentsMm.left)),
    bottom: margin(Math.min(textExtentsMm.bottom, 40)),
    left: margin(textExtentsMm.left),
  };
  proposed.marginsMm = m;
  tokens.push({
    token: 'marginsMm',
    value: m,
    confidence: 'medium',
    note: 'Measured from the outer edge of the text, which is at least the real margin. The right and bottom margins are estimates.',
  });

  // Sizes by character weight.
  const bySize = new Map<number, number>();
  for (const i of items) bySize.set(round(i.size, 1), (bySize.get(round(i.size, 1)) ?? 0) + i.str.length);
  const bodySize = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const largest = Math.max(...items.map((i) => i.size));
  const bodyItems = items.filter((i) => Math.abs(i.size - bodySize) < 0.25);
  const nameItem = items.reduce((a, b) => (b.size > a.size ? b : a));
  const headingSizes = [...bySize.keys()].filter((s) => s > bodySize + 0.4 && s < largest - 0.5);
  const headingItems = items.filter((i) => headingSizes.some((s) => Math.abs(i.size - s) < 0.25));
  proposed.fontSizePt = clamp(round(bodySize * 2, 0) / 2, 8, 14);
  tokens.push({
    token: 'fontSizePt',
    value: proposed.fontSizePt,
    confidence: 'high',
    note: `Most text is ${bodySize}pt.`,
  });

  const bodyGeneric = (
    median(bodyItems.map((i) => (i.generic === 'serif' ? 1 : i.generic === 'sans-serif' ? 0 : 0.5))) >= 0.75
      ? 'serif'
      : median(bodyItems.map((i) => (i.generic === 'serif' ? 1 : i.generic === 'sans-serif' ? 0 : 0.5))) <=
          0.25
        ? 'sans-serif'
        : 'unknown'
  ) as Item['generic'];
  const headingGeneric = nameItem.generic;
  const bodyFont = pickFamily(bodyGeneric, embedded);
  const headingFont = pickFamily(headingGeneric, embedded);
  proposed.bodyFont = bodyFont.font;
  proposed.headingFont = headingFont.font;
  tokens.push({
    token: 'bodyFont',
    value: bodyFont.font,
    confidence: bodyFont.confidence,
    note: bodyFont.note,
  });
  tokens.push({
    token: 'headingFont',
    value: headingFont.font,
    confidence: headingFont.confidence,
    note: headingFont.note,
  });
  if (bodyFont.confidence === 'low')
    unsupported.push(
      'The original body font is not in the licensed allowlist, so its exact letterforms cannot be reproduced.',
    );

  // Line height: spacing of consecutive body lines (lower quartile avoids paragraph gaps).
  const lines = bodyItems
    .filter((i) => i.page === 1)
    .map((i) => round(i.y, 1))
    .filter((y, idx, arr) => arr.indexOf(y) === idx)
    .sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let k = 1; k < lines.length; k++) {
    const g = lines[k]! - lines[k - 1]!;
    if (g > bodySize * 0.9 && g < bodySize * 2.2) gaps.push(g);
  }
  let lineHeightRatio: number | null = null;
  if (gaps.length >= 4) {
    lineHeightRatio = round(quantile(gaps, 0.25) / bodySize);
    proposed.lineHeight = clamp(round(lineHeightRatio), 1, 1.8);
    tokens.push({
      token: 'lineHeight',
      value: proposed.lineHeight,
      confidence: 'medium',
      note: 'Estimated from the spacing of consecutive body lines.',
    });
  } else {
    unsupported.push('Line height could not be measured (too few consecutive body lines).');
  }

  // Heading case: section headings are short lines standing alone on their row (size alone is not enough, headings
  // are often body-sized). Upper case wins when at least three such lines have no lowercase letter.
  const standalone = items.filter(
    (i) =>
      i !== nameItem &&
      i.str.trim().length >= 4 &&
      i.str.trim().length <= 32 &&
      !items.some((o) => o !== i && o.page === i.page && Math.abs(o.y - i.y) < 2),
  );
  const upperCount = standalone.filter((i) => !/\p{Ll}/u.test(i.str) && /\p{Lu}/u.test(i.str)).length;
  let headingCase: DesignProfile['headingCase'] = null;
  if (upperCount >= 3) {
    headingCase = 'upper';
  } else if (standalone.length >= 2) {
    headingCase = 'title';
  }
  if (headingCase) {
    proposed.headingCase = headingCase;
    tokens.push({
      token: 'headingCase',
      value: headingCase,
      confidence: headingCase === 'upper' ? 'medium' : 'low',
      note: 'Inferred from short standalone lines. Small caps cannot be told apart from capitals.',
    });
  } else {
    unsupported.push('Section headings could not be identified, so heading case was not reconstructed.');
  }

  // Header alignment: is the largest text centred on the page?
  const nameCentre = nameItem.x + nameItem.w / 2;
  const headerAlign: 'left' | 'center' =
    Math.abs(nameCentre - width / 2) < width * 0.04 && nameItem.x > width * 0.15 ? 'center' : 'left';
  proposed.headerAlign = headerAlign;
  tokens.push({
    token: 'headerAlign',
    value: headerAlign,
    confidence: 'medium',
    note: 'Position of the largest text line.',
  });

  // Columns.
  const columns: 1 | 2 = detectTwoColumns(first, width) ? 2 : 1;
  proposed.columns = columns;
  tokens.push({
    token: 'columns',
    value: columns,
    confidence: columns === 2 ? 'medium' : 'high',
    note:
      columns === 2
        ? 'A vertical gutter with text on both sides was found.'
        : 'No text-free gutter was found.',
  });

  // Page numbers.
  proposed.pageNumbers = pageNumbers;
  tokens.push({
    token: 'pageNumbers',
    value: pageNumbers,
    confidence: 'medium',
    note: 'A page-number line was ' + (pageNumbers ? 'found.' : 'not found.'),
  });

  // Accent colour: the most-used chromatic text colour.
  const chromatic = [...colorChars.entries()]
    .filter(([c]) => chroma(c) >= 40 && luma(c) < 235)
    .sort((a, b) => b[1] - a[1]);
  const accent = chromatic[0]?.[0] ?? null;
  if (accent) {
    proposed.accentColor = accent;
    tokens.push({
      token: 'accentColor',
      value: accent,
      confidence: chromatic[0]![1] >= 25 ? 'medium' : 'low',
      note: 'Most-used coloured text (usually headings or links).',
    });
  } else {
    unsupported.push('No coloured text was found; the accent colour was left unchanged.');
  }

  unsupported.push(
    'Section rules, boxes, icons, images and shading are not read from the file; rules and section spacing keep their current values.',
    'Header layout beyond left or centred alignment, and per-section ordering, are not inferred from the layout.',
  );
  if (numPages > 6) warnings.push('Only the first six pages were analysed.');
  if (textExtentsMm.left < 8 || textExtentsMm.top < 8)
    warnings.push('The original margins are tighter than the 8 mm minimum; proposed margins were raised.');

  // Closest template (a suggestion; the user chooses).
  let closest: ReconstructionReport['closestTemplate'];
  if (columns === 2)
    closest = {
      id: 'contour',
      confidence: 'medium',
      reason: 'Two columns were detected. Contour is the two-column template.',
    };
  else if (headerAlign === 'center' && headingGeneric === 'serif')
    closest = {
      id: 'index',
      confidence: 'low',
      reason: 'A centred serif header resembles the classic Index layout.',
    };
  else
    closest = {
      id: 'ledger',
      confidence: 'low',
      reason: 'Single column; Ledger is the plain readable default.',
    };

  return {
    profile: {
      extractorVersion: RECONSTRUCT_VERSION,
      pages: numPages,
      page: { widthPt: round(width, 1), heightPt: round(height, 1), paper },
      textExtentsMm,
      columns,
      body: { sizePt: bodySize, generic: bodyGeneric },
      heading: {
        sizePt: round(median(headingItems.map((i) => i.size)) || bodySize, 1),
        generic: headingGeneric,
      },
      largestSizePt: round(largest, 1),
      lineHeightRatio,
      headerAlign,
      headingCase,
      pageNumbers,
      embeddedFonts: embedded,
      accentColor: accent,
    },
    proposedStyle: { ...proposed, templateId: closest.id },
    closestTemplate: closest,
    tokens,
    unsupported,
    warnings,
  };
}
