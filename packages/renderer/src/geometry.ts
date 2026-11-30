import type { ResumeStyle } from '@resume-studio/domain';

export type Flow = 'main' | 'side';

export const PAPER_MM: Record<ResumeStyle['paper'], { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  Letter: { w: 215.9, h: 279.4 },
};

/** CSS reference pixels per millimetre (96 px per inch). */
export const PX_PER_MM = 96 / 25.4;

export interface ColumnBox {
  flow: Flow;
  /** Position and size in millimetres relative to the page's top-left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageGeometry {
  pageW: number;
  pageH: number;
  twoColumn: boolean;
  columns: ColumnBox[];
  /** Width of the tinted sidebar band (two-column layout only), from the page's left edge. */
  sideBandW?: number | undefined;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Two-column layout is used only by the Contour resume template; letters are always single-column. */
export function usesTwoColumns(style: ResumeStyle, kind: 'resume' | 'letter'): boolean {
  return kind === 'resume' && style.templateId === 'contour';
}

export function pageGeometry(style: ResumeStyle, kind: 'resume' | 'letter'): PageGeometry {
  const paper = PAPER_MM[style.paper];
  const m = style.marginsMm;
  const cw = round2(paper.w - m.left - m.right);
  const ch = round2(paper.h - m.top - m.bottom);
  if (!usesTwoColumns(style, kind)) {
    return {
      pageW: paper.w,
      pageH: paper.h,
      twoColumn: false,
      columns: [{ flow: 'main', x: m.left, y: m.top, w: cw, h: ch }],
    };
  }
  const gap = 7;
  const side = round2(Math.round(cw * 0.31 * 10) / 10);
  const main = round2(cw - side - gap);
  return {
    pageW: paper.w,
    pageH: paper.h,
    twoColumn: true,
    columns: [
      { flow: 'side', x: m.left, y: m.top, w: side, h: ch },
      { flow: 'main', x: round2(m.left + side + gap), y: m.top, w: main, h: ch },
    ],
    sideBandW: round2(m.left + side + gap / 2),
  };
}
