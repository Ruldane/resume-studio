import type { LetterDocument, ResumeDocument, ResumeStyle } from '@resume-studio/domain';
import { escapeHtml } from '@resume-studio/domain';
import { fontFaceCss, fontStack } from './fonts';
import { type Flow, type PageGeometry, pageGeometry } from './geometry';
import { type FlowItem, letterItems, resumeItems, templateCss } from './templates';
import { type DocView, documentTitle, docView } from './view';

export interface BuildHtmlOptions {
  /** Embed the document fonts as data: URLs (default true). Without them, generic system fonts are used. */
  embedFonts?: boolean;
}

/** Content Security Policy for every generated document: no scripts, no network, inline styles and data: fonts only. */
export const DOCUMENT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";

export interface DocumentParts {
  view: DocView;
  items: FlowItem[];
  geometry: PageGeometry;
  style: ResumeStyle;
  kind: 'resume' | 'letter';
}

export function documentParts(doc: ResumeDocument | LetterDocument): DocumentParts {
  const view = docView(doc);
  const items = view.kind === 'letter' ? letterItems(view) : resumeItems(view, doc.style);
  return { view, items, geometry: pageGeometry(doc.style, doc.kind), style: doc.style, kind: doc.kind };
}

const mm = (n: number) => `${Math.round(n * 100) / 100}mm`;

function baseCss(parts: DocumentParts, embedFonts: boolean): string {
  const { style, geometry: g } = parts;
  const fonts = embedFonts
    ? [...new Set([style.bodyFont, style.headingFont])].map((f) => fontFaceCss(f)).join('\n')
    : '';
  const m = style.marginsMm;
  const cols = g.columns.map((c) => `.rs-flow-${c.flow}{width:${mm(c.w)}}`).join('');
  const pageNoBottom = Math.max(3, (m.bottom - 3) / 2);
  return `${fonts}
@page{size:${mm(g.pageW)} ${mm(g.pageH)};margin:0}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;border:0}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact;-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{background:#fff;color:var(--ink);font-family:${fontStack(style.bodyFont)};font-size:${style.fontSizePt}pt;line-height:${style.lineHeight};font-kerning:normal;font-variant-ligatures:no-common-ligatures no-discretionary-ligatures;font-synthesis:small-caps;hyphens:manual;-webkit-hyphens:manual;overflow-wrap:break-word;text-rendering:geometricPrecision}
:root{--heading:${fontStack(style.headingFont)}}
a{color:inherit;text-decoration:none}
strong{font-weight:600}
em{font-style:italic}
h1,h2,h3{font-size:inherit;font-weight:inherit}
ul{list-style:none}
.rs-flow{position:relative}
.rs-block{display:block;break-inside:avoid}
.rs-at-top{padding-top:0!important}
${cols}
.rs-continuous .rs-sheet{width:${mm(g.pageW)};min-height:${mm(g.pageH)};padding:${mm(m.top)} ${mm(m.right)} ${mm(m.bottom)} ${mm(m.left)};margin:0 auto;background:#fff;display:flex;align-items:flex-start;column-gap:${g.twoColumn ? mm(g.columns[1]!.x - g.columns[0]!.x - g.columns[0]!.w) : '0'}}
.rs-page{position:relative;width:${mm(g.pageW)};height:${mm(g.pageH)};overflow:hidden;background:#fff;break-after:page;page-break-after:always}
.rs-page:last-child{break-after:auto;page-break-after:auto}
.rs-col{position:absolute}
.rs-side-band{position:absolute;left:0;top:0;bottom:0;width:${mm(g.sideBandW ?? 0)}}
.rs-page-number{position:absolute;right:${mm(m.right)};bottom:${mm(pageNoBottom)};font-size:8pt;line-height:1;color:var(--muted)}
@media screen{body.rs-paged,body.rs-continuous{background:#E7E5E0;padding:8mm 0}.rs-page{margin:0 auto 8mm;box-shadow:0 0.4mm 2mm rgba(0,0,0,0.16)}}
@media print{body.rs-paged,body.rs-continuous{background:#fff;padding:0}.rs-page{margin:0;box-shadow:none}}
`;
}

function wrap(parts: DocumentParts, bodyClass: string, body: string, embedFonts: boolean): string {
  const lang = parts.view.locale;
  const css = baseCss(parts, embedFonts) + templateCss(parts.style, parts.kind);
  const kindCls = parts.kind === 'letter' ? 'rs-letter' : 'rs-resume';
  return (
    `<!DOCTYPE html>\n<html lang="${escapeHtml(lang)}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${DOCUMENT_CSP}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="referrer" content="no-referrer">` +
    `<title>${escapeHtml(documentTitle(parts.view))}</title>` +
    `<style>${css}</style></head>` +
    `<body class="rs-doc ${kindCls} rs-tpl-${parts.style.templateId} ${bodyClass}">${body}</body></html>`
  );
}

/** Serialises flow items, wrapping consecutive list items of the same entry in one <ul>. */
export function itemsHtml(items: FlowItem[], atTop: ReadonlySet<string> = new Set()): string {
  let out = '';
  let openList: string | undefined;
  for (const item of items) {
    if (openList !== undefined && item.listKey !== openList) {
      out += '</ul>';
      openList = undefined;
    }
    if (item.listKey !== undefined && openList === undefined) {
      out += `<ul class="rs-list" data-entry-id="${escapeHtml(item.listKey)}">`;
      openList = item.listKey;
    }
    out += atTop.has(item.id)
      ? item.html.replace('class="rs-block ', 'class="rs-block rs-at-top ')
      : item.html;
  }
  if (openList !== undefined) out += '</ul>';
  return out;
}

function flowOrder(parts: DocumentParts): Flow[] {
  return parts.geometry.columns.map((c) => c.flow);
}

/**
 * Static, self-contained HTML of the whole document as one continuous sheet (no page breaks). Contains no scripts and
 * no remote resources. Every atomic block carries `data-block-id` (plus `data-section-id` / `data-entry-id`) for
 * editor mapping. This is the measurement source for pagination; use `paginate()` for the paged preview.
 */
export function buildDocumentHtml(doc: ResumeDocument | LetterDocument, opts: BuildHtmlOptions = {}): string {
  return continuousHtml(documentParts(doc), opts);
}

export function continuousHtml(parts: DocumentParts, opts: BuildHtmlOptions = {}): string {
  const flows = flowOrder(parts)
    .map(
      (f) =>
        `<div class="rs-flow rs-flow-${f}" data-flow="${f}">${itemsHtml(parts.items.filter((i) => i.flow === f))}</div>`,
    )
    .join('');
  return wrap(parts, 'rs-continuous', `<main class="rs-sheet">${flows}</main>`, opts.embedFonts !== false);
}

export interface PageAssignment {
  pages: number;
  /** Item ids per flow per page. */
  assignments: Record<Flow, string[][]>;
  atTop: ReadonlySet<string>;
}

/** Static paged HTML: one fixed-size `.rs-page` box per page, columns absolutely positioned inside the margins. */
export function buildPagedHtml(parts: DocumentParts, a: PageAssignment, opts: BuildHtmlOptions = {}): string {
  const byId = new Map(parts.items.map((i) => [i.id, i]));
  const g = parts.geometry;
  let body = '';
  for (let p = 0; p < a.pages; p++) {
    let page = `<div class="rs-page" data-page="${p + 1}">`;
    if (g.twoColumn) page += '<div class="rs-side-band"></div>';
    for (const col of g.columns) {
      const ids = a.assignments[col.flow]?.[p] ?? [];
      const items = ids.map((id) => byId.get(id)!).filter(Boolean);
      page += `<div class="rs-flow rs-flow-${col.flow} rs-col" data-flow="${col.flow}" style="left:${mm(col.x)};top:${mm(col.y)};width:${mm(col.w)};height:${mm(col.h)}">${itemsHtml(items, a.atTop)}</div>`;
    }
    if (parts.style.pageNumbers && a.pages > 1)
      page += `<div class="rs-page-number">Page ${p + 1} of ${a.pages}</div>`;
    page += '</div>';
    body += page;
  }
  return wrap(parts, 'rs-paged', body, opts.embedFonts !== false);
}
