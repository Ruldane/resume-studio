import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { contentHash } from './hash';
import type { OverflowEntry } from './layout';
import { type BlockBox, runLayout } from './paginate';
import { RENDERER_VERSION } from './version';

export interface PdfResult {
  bytes: Uint8Array;
  pages: number;
  blockMap: BlockBox[];
  overflow: OverflowEntry[];
  warnings: string[];
  /** The exact paged HTML that was printed (identical to the preview). */
  html: string;
  rendererVersion: string;
  contentHash: string;
}

/**
 * Prints the paginated HTML with Chromium (CSS page size, backgrounds, tagged PDF). Network is blocked, page
 * JavaScript is disabled, render timestamps are neutralised and the title is "<Name> — Resume"; no author is set.
 */
export async function renderPdf(doc: ResumeDocument | LetterDocument): Promise<PdfResult> {
  const run = await runLayout(doc, { pdf: true });
  return {
    bytes: run.pdf!,
    pages: run.pages,
    blockMap: run.blockMap,
    overflow: run.overflow,
    warnings: run.warnings,
    html: run.html,
    rendererVersion: RENDERER_VERSION,
    contentHash: contentHash(doc),
  };
}
