import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { type InlineNode, parseInline } from '@resume-studio/domain';
import mammoth from 'mammoth';
import { extractLinks, extractTextItems, getDocumentProxy } from 'unpdf';
import { contentHash, sha256Hex } from './hash';
import type { OverflowEntry } from './layout';
import { tokenize } from './normalize';
import { paginate } from './paginate';
import { type CriticalField, expectedText } from './text-exports';
import { RENDERER_VERSION } from './version';
import { docView } from './view';

export const RECALL_TARGET = 0.98;

export const PARSER_DISCLAIMER =
  'Local compatibility check: it measures whether the text of this exact file can be extracted, complete and in order, ' +
  'by open-source parsers (pdf.js for PDF, Mammoth for DOCX). It is not an ATS score and does not predict how any ' +
  "vendor's applicant tracking system will parse, rank or filter the document.";

export interface ParserReport {
  kind: 'pdf' | 'docx';
  status: 'pass' | 'warn' | 'fail';
  /** Multiset recall of expected tokens found in the extracted text (0–1). */
  recall: number;
  expectedTokenCount: number;
  matchedTokenCount: number;
  /** Sample (≤ 30, unique) of expected tokens not found. */
  missingTokens: string[];
  criticalMissing: Array<{ label: string; text: string }>;
  orderWarnings: string[];
  /** PDF page count; null for DOCX (pagination is decided by the word processor). */
  pageCount: number | null;
  overflow: OverflowEntry[];
  /** Reasons for a failing status. */
  failures: string[];
  warnings: string[];
  extractedText: string;
  artifactChecksum: string;
  contentHash: string;
  rendererVersion: string;
  checkedAt: string;
  thresholds: { recall: number; criticalFields: 1 };
  disclaimer: string;
}

export interface VerifyOptions {
  kind: 'pdf' | 'docx';
  bytes: Uint8Array;
  /** Layout report of the render that produced the PDF (from renderPdf/paginate). Computed when omitted. */
  layout?: { pages: number; overflow: OverflowEntry[]; warnings?: string[] } | undefined;
  now?: Date;
}

interface Extraction {
  text: string;
  pageCount: number | null;
  links: string[];
  failures: string[];
  warnings: string[];
}

/** Joins pdf.js text items in content-stream order, inserting a space or newline where glyph runs are separated. */
function joinItems(
  items: Array<{ str: string; x: number; y: number; width: number; fontSize: number; hasEOL: boolean }>,
): string {
  let out = '';
  let prev: (typeof items)[number] | undefined;
  for (const it of items) {
    if (it.str === '') {
      if (it.hasEOL) out += '\n';
      continue;
    }
    if (prev && out && !/\s$/.test(out) && !/^\s/.test(it.str)) {
      const size = Math.max(1, prev.fontSize);
      const sameLine = Math.abs(it.y - prev.y) < size * 0.4;
      const gap = it.x - (prev.x + prev.width);
      if (!sameLine) out += '\n';
      else if (gap > size * 0.12) out += ' ';
    }
    out += it.str;
    if (it.hasEOL) out += '\n';
    prev = it;
  }
  return out;
}

async function extractPdf(bytes: Uint8Array): Promise<Extraction> {
  const failures: string[] = [];
  const warnings: string[] = [];
  const pdf = await getDocumentProxy(bytes.slice());
  try {
    const { items } = await extractTextItems(pdf);
    const { links } = await extractLinks(pdf);
    const pages: string[] = [];
    let offPage = 0;
    let tiny = 0;
    for (let i = 0; i < items.length; i++) {
      const page = await pdf.getPage(i + 1);
      const [x0, y0, x1, y1] = page.view as [number, number, number, number];
      const list = items[i]!;
      for (const it of list) {
        if (!it.str.trim()) continue;
        if (it.x < x0 - 2 || it.x + it.width > x1 + 2 || it.y < y0 - 2 || it.y > y1 + 2) offPage++;
        if (it.fontSize > 0 && it.fontSize < 6) tiny++;
      }
      pages.push(joinItems(list));
    }
    if (offPage) failures.push(`${offPage} text runs are positioned outside the page.`);
    if (tiny) warnings.push(`${tiny} text runs are smaller than 6 pt and may be hard to read or parse.`);
    return { text: pages.join('\n\f\n'), pageCount: pdf.numPages, links: links.flat(), failures, warnings };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function extractDocx(bytes: Uint8Array): Promise<Extraction> {
  const buffer = Buffer.from(bytes);
  const raw = await mammoth.extractRawText({ buffer });
  const html = await mammoth.convertToHtml({ buffer });
  const links = [...html.value.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
  return { text: raw.value, pageCount: null, links, failures: [], warnings: [] };
}

function normUrl(u: string): string {
  try {
    return new URL(u).href.replace(/\/$/, '');
  } catch {
    return u.trim().replace(/\/$/, '');
  }
}

function inlineLinks(nodes: InlineNode[]): string[] {
  return nodes.flatMap((n) =>
    n.type === 'link' ? [n.href] : n.type === 'text' ? [] : inlineLinks(n.children),
  );
}

/** Web links the reader should be able to click: contact links, entry URLs and inline http(s) links. */
function expectedLinks(doc: ResumeDocument | LetterDocument): string[] {
  const v = docView(doc);
  const links = v.contact.filter((c) => c.kind === 'link' && c.href).map((c) => c.href!);
  const blocks =
    v.kind === 'resume'
      ? [
          ...(v.headline ? [v.headline] : []),
          ...v.summary,
          ...v.sections.flatMap((s) => s.entries.flatMap((e) => [...e.description, ...e.bullets])),
        ]
      : v.body;
  if (v.kind === 'resume')
    for (const s of v.sections) for (const e of s.entries) if (e.link) links.push(e.link.href);
  for (const b of blocks) links.push(...inlineLinks(parseInline(b.text)));
  return [...new Set(links.filter((l) => /^https?:/i.test(l)))];
}

interface FieldMatch {
  missing: CriticalField[];
  orderWarnings: string[];
  brokenWords: string[];
}

function matchCriticalFields(fields: CriticalField[], extractedTokens: string[]): FieldMatch {
  const hay = ` ${extractedTokens.join(' ')} `;
  const squashed = extractedTokens.join('');
  const missing: CriticalField[] = [];
  const orderWarnings: string[] = [];
  const brokenWords: string[] = [];
  let cursor = 0;
  for (const f of fields) {
    const ft = tokenize(f.text);
    const needle = ` ${ft.join(' ')} `;
    const anywhere = hay.indexOf(needle);
    if (anywhere < 0) {
      if (squashed.includes(ft.join(''))) brokenWords.push(f.text);
      else missing.push(f);
      continue;
    }
    if (!f.ordered) continue;
    const pos = hay.indexOf(needle, cursor);
    if (pos >= 0) cursor = pos + needle.length - 1;
    else
      orderWarnings.push(
        `${f.label} "${f.text}" appears earlier than expected in the extracted reading order.`,
      );
  }
  return { missing, orderWarnings, brokenWords };
}

/**
 * Verifies an exported artifact against the structured document: extracts its text, normalises it, measures
 * multiset token recall (target ≥ 0.98), requires 100% of critical fields, checks reading order, page count,
 * clickable links and the layout overflow report. Results are tied to the artifact checksum, content hash and
 * renderer version. This is a local compatibility check, not a vendor ATS score.
 */
export async function verifyArtifact(
  doc: ResumeDocument | LetterDocument,
  opts: VerifyOptions,
): Promise<ParserReport> {
  const expected = expectedText(doc);
  const failures: string[] = [];
  const warnings: string[] = [];
  let overflow: OverflowEntry[] = [];

  let ex: Extraction;
  try {
    ex = opts.kind === 'pdf' ? await extractPdf(opts.bytes) : await extractDocx(opts.bytes);
  } catch (e) {
    ex = {
      text: '',
      pageCount: null,
      links: [],
      failures: [`Text extraction failed: ${(e as Error).message}`],
      warnings: [],
    };
  }
  failures.push(...ex.failures);
  warnings.push(...ex.warnings);

  if (opts.kind === 'pdf') {
    const layout = opts.layout ?? (await paginate(doc));
    overflow = [...layout.overflow];
    warnings.push(...(layout.warnings ?? []));
    if (overflow.length)
      failures.push(`${overflow.length} block(s) overflow the page content area (clipped or off-page).`);
    if (ex.pageCount !== null && ex.pageCount !== layout.pages) {
      failures.push(`PDF has ${ex.pageCount} pages but the layout produced ${layout.pages}.`);
    }
  }

  const extractedTokens = tokenize(ex.text);
  if (!extractedTokens.length) failures.push('No selectable text could be extracted.');

  const counts = new Map<string, number>();
  for (const t of extractedTokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  let matched = 0;
  const missing = new Set<string>();
  for (const t of expected.tokens) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      matched++;
      counts.set(t, c - 1);
    } else missing.add(t);
  }
  const recall = expected.tokens.length ? matched / expected.tokens.length : 1;
  if (recall < RECALL_TARGET)
    failures.push(`Token recall ${(recall * 100).toFixed(1)}% is below the ${RECALL_TARGET * 100}% target.`);

  const fields = matchCriticalFields(expected.criticalFields, extractedTokens);
  if (fields.missing.length)
    failures.push(`${fields.missing.length} critical field(s) missing from the extracted text.`);
  if (fields.brokenWords.length) {
    warnings.push(
      `Some critical fields are only found after re-joining words broken across lines: ${fields.brokenWords.slice(0, 5).join('; ')}.`,
    );
  }
  const orderWarnings = fields.orderWarnings.slice(0, 25);
  if (fields.orderWarnings.length > 25)
    orderWarnings.push(`…and ${fields.orderWarnings.length - 25} more reading-order differences.`);

  const have = new Set(ex.links.map(normUrl));
  const missingLinks = expectedLinks(doc).filter((l) => !have.has(normUrl(l)));
  if (missingLinks.length)
    warnings.push(`Links not clickable in the ${opts.kind.toUpperCase()}: ${missingLinks.join(', ')}.`);

  const status: ParserReport['status'] = failures.length
    ? 'fail'
    : orderWarnings.length || warnings.length
      ? 'warn'
      : 'pass';
  return {
    kind: opts.kind,
    status,
    recall: Math.round(recall * 10000) / 10000,
    expectedTokenCount: expected.tokens.length,
    matchedTokenCount: matched,
    missingTokens: [...missing].slice(0, 30),
    criticalMissing: fields.missing.map(({ label, text }) => ({ label, text })),
    orderWarnings,
    pageCount: ex.pageCount,
    overflow,
    failures,
    warnings: [...new Set(warnings)],
    extractedText: ex.text,
    artifactChecksum: sha256Hex(opts.bytes),
    contentHash: contentHash(doc),
    rendererVersion: RENDERER_VERSION,
    checkedAt: (opts.now ?? new Date()).toISOString(),
    thresholds: { recall: RECALL_TARGET, criticalFields: 1 },
    disclaimer: PARSER_DISCLAIMER,
  };
}
