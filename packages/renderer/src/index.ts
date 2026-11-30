/**
 * @resume-studio/renderer — deterministic document rendering, export and local parsing verification (SPEC §13).
 * Server-side only (uses Node fs/crypto and headless Chromium).
 */
export { closeRenderer, rendererBrowserInfo } from './browser';
export {
  CHECKLIST_NOTICE,
  type Checklist,
  type ChecklistSection,
  checklistMarkdown,
  mergePdfs,
  renderChecklistPdf,
  renderVariant,
  type VariantRender,
} from './contact-sheet';
export { type DocxResult, renderDocx } from './docx';
export { type ArtifactFilenameInput, artifactFilename } from './filename';
export { contactLinkText, displayUrl, formatDateRange, formatPartialDate, safeHref } from './format';
export { PAPER_MM, type PageGeometry, PX_PER_MM, pageGeometry } from './geometry';
export { contentHash, sha256Hex, stableStringify } from './hash';
export { type BuildHtmlOptions, buildDocumentHtml, DOCUMENT_CSP } from './html';
export { type Distribution, distributeBlocks, type MeasuredBlock, type OverflowEntry } from './layout';
export { normalizeText, tokenize } from './normalize';
export { type BlockBox, layoutWarnings, type PaginatedResult, paginate } from './paginate';
export { type PdfResult, renderPdf } from './pdf';
export {
  allowlistedFont,
  type Confidence,
  type DesignProfile,
  type DesignToken,
  embeddedFontNames,
  RECONSTRUCT_VERSION,
  type ReconstructionReport,
  reconstructDesign,
} from './reconstruct';
export {
  type CriticalField,
  type ExpectedText,
  expectedText,
  inlineToMarkdown,
  renderJson,
  renderMarkdown,
  renderPlainText,
} from './text-exports';
export {
  PARSER_DISCLAIMER,
  type ParserReport,
  RECALL_TARGET,
  type VerifyOptions,
  verifyArtifact,
} from './verify';
export { RENDERER_VERSION } from './version';
