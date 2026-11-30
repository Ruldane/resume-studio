import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { escapeHtml } from '@resume-studio/domain';
import { PDFDocument } from 'pdf-lib';
import { withIsolatedPage } from './browser';
import { contentHash } from './hash';
import type { OverflowEntry } from './layout';
import { tokenize } from './normalize';
import { renderPdf } from './pdf';
import { renderPlainText } from './text-exports';
import { type ParserReport, verifyArtifact } from './verify';

/**
 * Comparison contact sheet (SPEC 3.5, A15): each variant is rendered by the same paginated HTML renderer that prints
 * the PDF, and its PDF is run through the local parse check. Reports facts and denominators; never a single score.
 */
export interface VariantRender {
  /** Static paged HTML (no scripts, no network), identical to what is printed to PDF. */
  html: string;
  pages: number;
  pageSize: { widthMm: number; heightMm: number };
  overflow: OverflowEntry[];
  layoutWarnings: string[];
  contentHash: string;
  wordCount: number;
  parse: {
    status: ParserReport['status'];
    recall: number;
    expectedTokenCount: number;
    matchedTokenCount: number;
    criticalMissing: Array<{ label: string; text: string }>;
    orderWarnings: string[];
    warnings: string[];
    failures: string[];
  };
}

export async function renderVariant(doc: ResumeDocument | LetterDocument): Promise<VariantRender> {
  const pdf = await renderPdf(doc);
  const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
  const geom = pdf.html.match(/@page\{size:([\d.]+)mm ([\d.]+)mm/);
  return {
    html: pdf.html,
    pages: pdf.pages,
    pageSize: { widthMm: Number(geom?.[1] ?? 210), heightMm: Number(geom?.[2] ?? 297) },
    overflow: pdf.overflow,
    layoutWarnings: pdf.warnings,
    contentHash: contentHash(doc),
    wordCount: tokenize(renderPlainText(doc)).length,
    parse: {
      status: report.status,
      recall: report.recall,
      expectedTokenCount: report.expectedTokenCount,
      matchedTokenCount: report.matchedTokenCount,
      criticalMissing: report.criticalMissing,
      orderWarnings: report.orderWarnings,
      warnings: report.warnings,
      failures: report.failures,
    },
  };
}

// ───────────────────────────── packet PDFs (SPEC 12.3, 13.3) ─────────────────────────────

/**
 * Concatenates PDFs (resume then letter) into one file. Pages are copied as-is, so text stays selectable and the
 * extracted text of each part is unchanged. No author, no dates and no producer string are written.
 */
export async function mergePdfs(
  parts: Uint8Array[],
  title?: string,
): Promise<{ bytes: Uint8Array; pages: number }> {
  const out = await PDFDocument.create({ updateMetadata: false });
  for (const bytes of parts) {
    const src = await PDFDocument.load(bytes, { updateMetadata: false });
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
  }
  if (title) out.setTitle(title);
  out.setProducer('');
  out.setCreator('');
  const saved = await out.save({ useObjectStreams: false });
  return { bytes: saved, pages: out.getPageCount() };
}

export interface ChecklistSection {
  heading: string;
  items: Array<{ text: string; state?: 'ok' | 'todo' | 'blocked' | 'info' }>;
}

export interface Checklist {
  title: string;
  subtitle?: string;
  sections: ChecklistSection[];
}

const STATE_MARK = { ok: '[x]', todo: '[ ]', blocked: '[!]', info: '-' } as const;

export const CHECKLIST_NOTICE = 'INTERNAL: for you only. Do not send this file to an employer.';

export function checklistMarkdown(c: Checklist): string {
  const lines = [`# ${c.title}`, '', `> ${CHECKLIST_NOTICE}`, ''];
  if (c.subtitle) lines.push(c.subtitle, '');
  for (const s of c.sections) {
    lines.push(`## ${s.heading}`, '');
    for (const i of s.items) lines.push(`${STATE_MARK[i.state ?? 'info']} ${i.text}`.replace(/^- /, '- '));
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

const CHECKLIST_CSS = `
@page{size:A4;margin:18mm}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:"Segoe UI",Arial,sans-serif;font-size:10.5pt;line-height:1.4;color:#1B2120}
h1{font-size:18pt;margin-bottom:2mm}
.notice{border:0.4mm solid #9A4A2A;color:#9A4A2A;padding:2mm 3mm;margin:3mm 0 5mm;font-weight:600}
.sub{color:#4A5452;margin-bottom:4mm}
h2{font-size:12pt;margin:5mm 0 2mm;border-bottom:0.25mm solid #C3C9C5;padding-bottom:1mm}
ul{list-style:none}
li{padding:0.8mm 0 0.8mm 7mm;position:relative}
li::before{content:attr(data-mark);position:absolute;left:0;font-family:monospace}
`;

/** Internal, user-only checklist as a PDF. Same escaped-HTML pipeline as documents: no scripts, no network. */
export async function renderChecklistPdf(c: Checklist): Promise<Uint8Array> {
  const body = c.sections
    .map(
      (s) =>
        `<h2>${escapeHtml(s.heading)}</h2><ul>${s.items
          .map((i) => `<li data-mark="${STATE_MARK[i.state ?? 'info']}">${escapeHtml(i.text)}</li>`)
          .join('')}</ul>`,
    )
    .join('');
  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${escapeHtml(c.title)}</title><style>${CHECKLIST_CSS}</style></head><body>` +
    `<h1>${escapeHtml(c.title)}</h1><p class="notice">${escapeHtml(CHECKLIST_NOTICE)}</p>` +
    `${c.subtitle ? `<p class="sub">${escapeHtml(c.subtitle)}</p>` : ''}${body}</body></html>`;
  return withIsolatedPage(async (page) => {
    await page.setContent(html, { waitUntil: 'load' });
    return new Uint8Array(await page.pdf({ preferCSSPageSize: true, printBackground: false }));
  });
}
