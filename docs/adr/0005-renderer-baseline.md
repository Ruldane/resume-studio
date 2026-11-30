# ADR-0005: Own HTML/CSS print renderer as the baseline

Status: accepted (M0/M1, extended in M6).

## Context
SPEC §13 requires a live paginated preview identical to the export, PDF with selectable text, DOCX, and verification of
the actual artifact. M0 asked for a bounded comparison with upstream renderers (Reactive Resume, RenderCV, Tailored) and
to adopt one only if stable.

## Decision
Use the project's own deterministic renderer (`packages/renderer`): block measurement in headless Chromium through
`playwright-core`, a pure pagination function, one paged HTML used for both preview and PDF printing, `docx` for DOCX, and
Markdown/JSON from the same document model. Fonts are self-hosted OFL packages inlined as data URLs, scripts and network
are disabled, and a fresh Chromium context is used per job. Every export is parsed back (`unpdf`, `mammoth`) and compared
with the expected text (token recall threshold 98 percent, critical fields must be present). The document model is
independent of any upstream schema, so an adapter can be added later.

## Consequences
- Four templates (Ledger, Fieldnotes, Index, Contour) and a byte-identical PDF for the same input.
- Chromium is a runtime dependency. The image installs Debian Chromium and sets `RENDERER_CHROMIUM_PATH`; Playwright's own
  browser download is not used in the image. Verified in M7: Debian Chromium 156 rendered the demo resume inside the
  built image (2 pages, recall 1.0).
- Reconstruction of an uploaded PDF layout is heuristic and was validated only on PDFs produced by this renderer.
- The M0 measurements behind not adopting an upstream renderer were not preserved as a document.
