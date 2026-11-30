import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { styleWarnings } from '@resume-studio/domain';
import type { Page } from 'playwright-core';
import { withIsolatedPage } from './browser';
import { PX_PER_MM } from './geometry';
import { buildPagedHtml, continuousHtml, type DocumentParts, documentParts } from './html';
import { distributeBlocks, type MeasuredBlock, type OverflowEntry } from './layout';

/** Position of one block on a page, in millimetres from the page's top-left corner. */
export interface BlockBox {
  blockId: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaginatedResult {
  /** Static paged HTML (no scripts): one `.rs-page` box per page. Same markup is printed to PDF. */
  html: string;
  pages: number;
  /** Units: millimetres relative to the top-left corner of the block's page. */
  blockMap: BlockBox[];
  overflow: OverflowEntry[];
  warnings: string[];
  pageSize: { widthMm: number; heightMm: number };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function layoutWarnings(doc: ResumeDocument | LetterDocument): string[] {
  const w = [...styleWarnings(doc.style)];
  if (doc.kind === 'resume' && doc.style.templateId === 'contour') {
    w.push(
      'Contour uses a two-column layout: some applicant tracking systems read the sidebar and the main column in a different order. Keep a single-column version for online application forms.',
    );
  } else if (doc.style.columns === 2) {
    w.push('This template is single-column; the two-column setting only applies to Contour.');
  }
  return [...new Set(w)];
}

async function loadHtml(page: Page, html: string): Promise<void> {
  await page.setContent(html, { waitUntil: 'load' });
  // Fonts are data: URLs; make sure every face used by the layout is decoded before measuring or printing.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function measure(page: Page): Promise<Array<{ id: string; height: number; padTop: number }>> {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('.rs-flow > .rs-block, .rs-flow > .rs-list > .rs-block'),
    ).map((el) => ({
      id: el.dataset.blockId ?? '',
      height: el.getBoundingClientRect().height,
      padTop: Number.parseFloat(getComputedStyle(el).paddingTop) || 0,
    })),
  );
}

interface GeometryCheck {
  pages: number;
  boxes: Array<{ id: string; page: number; x: number; y: number; w: number; h: number }>;
  issues: Array<{ id: string; reason: string }>;
}

/** Inspects the paged layout: block positions and any block that leaves its column (would be clipped or off-page). */
async function inspectGeometry(page: Page): Promise<GeometryCheck> {
  return page.evaluate(() => {
    const tol = 0.75;
    const out: GeometryCheck = { pages: 0, boxes: [], issues: [] };
    const pages = Array.from(document.querySelectorAll<HTMLElement>('.rs-page'));
    out.pages = pages.length;
    for (const p of pages) {
      const pr = p.getBoundingClientRect();
      const n = Number(p.dataset.page);
      for (const col of Array.from(p.querySelectorAll<HTMLElement>('.rs-col'))) {
        const cr = col.getBoundingClientRect();
        for (const el of Array.from(col.querySelectorAll<HTMLElement>('[data-block-id]'))) {
          const r = el.getBoundingClientRect();
          const id = el.dataset.blockId ?? '';
          out.boxes.push({ id, page: n, x: r.left - pr.left, y: r.top - pr.top, w: r.width, h: r.height });
          if (r.bottom > cr.bottom + tol || r.top < cr.top - tol) {
            out.issues.push({
              id,
              reason: 'Block extends outside the page content area and would be clipped.',
            });
          } else if (r.right > cr.right + tol || el.scrollWidth > el.clientWidth + 1) {
            out.issues.push({ id, reason: 'Text extends beyond the column width.' });
          }
        }
      }
    }
    return out;
  });
}

export interface LayoutRun extends PaginatedResult {
  pdf?: Uint8Array;
}

/** Full layout pipeline inside one isolated page: measure → distribute → build paged HTML → verify → (print). */
export async function runLayout(
  doc: ResumeDocument | LetterDocument,
  opts: { pdf?: boolean } = {},
): Promise<LayoutRun> {
  const parts: DocumentParts = documentParts(doc);
  return withIsolatedPage(async (page) => {
    await page.emulateMedia({ media: 'print' });
    await loadHtml(page, continuousHtml(parts));
    const measured = await measure(page);
    const byId = new Map(parts.items.map((i) => [i.id, i]));
    const blocks: MeasuredBlock[] = measured.map((m) => {
      const item = byId.get(m.id);
      if (!item) throw new Error(`Renderer invariant: unknown block ${m.id}`);
      return {
        id: m.id,
        flow: item.flow,
        height: m.height,
        padTop: m.padTop,
        keepWithNext: item.keepWithNext,
      };
    });
    if (blocks.length !== parts.items.length)
      throw new Error('Renderer invariant: measured block count differs from items.');
    // Every column has the same height; keep 1 px of slack for sub-pixel rounding.
    const capacity = parts.geometry.columns[0]!.h * PX_PER_MM - 1;
    const dist = distributeBlocks(blocks, capacity);
    const html = buildPagedHtml(parts, dist);
    await loadHtml(page, html);
    const geo = await inspectGeometry(page);

    const overflow: OverflowEntry[] = [...dist.overflow];
    for (const issue of geo.issues) {
      if (!overflow.some((o) => o.blockId === issue.id))
        overflow.push({ blockId: issue.id, reason: issue.reason });
    }
    const warnings = layoutWarnings(doc);
    if (geo.pages !== dist.pages)
      warnings.push(`Layout produced ${geo.pages} page boxes, expected ${dist.pages}.`);

    const blockMap: BlockBox[] = geo.boxes.map((b) => ({
      blockId: b.id,
      page: b.page,
      x: round2(b.x / PX_PER_MM),
      y: round2(b.y / PX_PER_MM),
      w: round2(b.w / PX_PER_MM),
      h: round2(b.h / PX_PER_MM),
    }));

    const result: LayoutRun = {
      html,
      pages: dist.pages,
      blockMap,
      overflow,
      warnings,
      pageSize: { widthMm: parts.geometry.pageW, heightMm: parts.geometry.pageH },
    };
    if (opts.pdf) {
      const buf = await page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        tagged: true,
        outline: false,
      });
      result.pdf = scrubPdfDates(new Uint8Array(buf));
    }
    return result;
  });
}

/**
 * Deterministic pagination in headless Chromium. Returns static paged HTML for both the preview iframe and the PDF,
 * a block map (mm) for the editor overlay and an overflow report.
 */
export async function paginate(doc: ResumeDocument | LetterDocument): Promise<PaginatedResult> {
  const { pdf: _pdf, ...rest } = await runLayout(doc);
  return rest;
}

/**
 * Chromium stamps the render time into the PDF Info dictionary. Replace it with a fixed, same-length value so the
 * byte layout (and xref offsets) is unchanged and no render timestamp leaks.
 */
export function scrubPdfDates(bytes: Uint8Array): Uint8Array {
  const s = Buffer.from(bytes).toString('latin1');
  const fixed = s.replace(/\/(CreationDate|ModDate) \(D:([^)]*)\)/g, (_m, key: string, value: string) => {
    const neutral = "20000101000000+00'00'".padEnd(value.length, ' ').slice(0, value.length);
    return `/${key} (D:${neutral})`;
  });
  return new Uint8Array(Buffer.from(fixed, 'latin1'));
}
