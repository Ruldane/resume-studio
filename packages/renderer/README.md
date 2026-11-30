# @resume-studio/renderer

Deterministic document rendering, export and local parsing verification for Resume Studio (SPEC §13.1, §13.3, §13.4, §14.1).
Server-side only: it uses Node `fs`/`crypto` and headless Chromium through `playwright-core`.

## API

| Function | Result |
|---|---|
| `buildDocumentHtml(doc, { embedFonts? })` | Static, self-contained HTML as one continuous sheet: no scripts, no remote resources, a CSP meta tag, fonts inlined as `data:` URLs. Every atomic block has `data-block-id`, plus `data-section-id` / `data-entry-id`. |
| `paginate(doc)` | `{ html, pages, blockMap, overflow, warnings, pageSize }`. `html` is static paged HTML, with one fixed-size `.rs-page` box per page. |
| `renderPdf(doc)` | `{ bytes, pages, blockMap, overflow, warnings, html, rendererVersion, contentHash }`. The PDF is printed from exactly the same paged HTML. |
| `renderDocx(doc)` | `{ bytes, warnings, rendererVersion, contentHash }`. The DOCX uses Title/Heading 1/Heading 2 styles, real numbered bullet lists, hyperlinks, and page size and margins from the style. `warnings` lists the ways it can look different from the PDF. |
| `renderMarkdown(doc)` / `renderPlainText(doc)` | Deterministic text exports. |
| `renderJson(doc, { includeProvenance = false })` | JSON with sorted keys. The public form drops claim and requirement ids, lock flags, the candidate and source-version ids, and hidden sections. |
| `expectedText(doc)` | `{ text, tokens, criticalFields }`, built from content only. Changing the style or template never changes it. |
| `verifyArtifact(doc, { kind: 'pdf' \| 'docx', bytes, layout? })` | A `ParserReport`: `pass`, `warn` or `fail`. See "Verification" below. |
| `contentHash(doc)`, `RENDERER_VERSION`, `artifactFilename(...)`, `closeRenderer()` | Helpers. |

Templates: **Ledger**, **Fieldnotes** and **Index** are single-column. **Contour** is two-column, with a sidebar for the contact details, skills, certifications and languages, and it always adds a reading-order warning. The cover letter layout uses the same style tokens and the masthead of the selected template. The `columns` style token only affects Contour: Contour is always two-column, and the single-column templates add a warning when `columns` is 2.

## Preview in the UI

- Show `paginate(doc).html` (or `renderPdf(...).html`) in an `<iframe sandbox="" srcdoc=...>`. Leave the sandbox empty: the document needs no scripts or same-origin access. This HTML is byte-for-byte what gets printed, so the preview matches the export.
- `blockMap` units are **millimetres** relative to the top-left corner of each page. Pages are stacked in the iframe with an 8 mm gap and 8 mm top padding on screen (`@media screen`). To place an overlay, take the `.rs-page` rectangle and multiply by its scale factor (`pageRectPx.width / pageSize.widthMm`). Synthetic block ids are `header`, `section:<sectionId>`, `entry:<entryId>`, `items:<entryId>` and `letter:<part>`. Every other id is a `DocumentBlock.id`.

## Determinism and isolation

- Layout pipeline: measure each atomic block in Chromium (print media, embedded fonts), then run the pure `distributeBlocks()` function (keep-with-next chains: section heading, then entry head, then first bullet; blocks are atomic; top padding is dropped at the start of a page), then build the paged HTML, then re-measure it to check for clipping and overflow, then print.
- The same input gives the same HTML, the same block map and byte-identical PDF bytes. Chromium's render timestamps are replaced with a fixed value of the same length. Cache keys should combine `contentHash` and `RENDERER_VERSION` (fonts are pinned by package version).
- Chromium runs with one shared browser and a fresh context for each job. Page JavaScript is disabled, every request is aborted, service workers are blocked, at most `RENDERER_CONCURRENCY` jobs run at once (default 2), and each job has a timeout (`RENDERER_TIMEOUT_MS`, default 45 s).
- Browser resolution order: `RENDERER_CHROMIUM_PATH`, then Playwright's bundled Chromium, then the `chrome` channel, then the `msedge` channel.

## Verification (local compatibility check, not an ATS score)

`verifyArtifact` works in these steps:

1. It extracts the text: pdf.js (through `unpdf`) for PDF, and Mammoth for DOCX.
2. It normalises the text: NFKC, case folding, re-joining hyphenated line breaks, and turning bullets and dashes into separators.
3. It measures the multiset recall of the expected tokens. The target is at least 0.98.
4. It requires 100% of the critical fields: name, email, phone, section headings, titles, organisations, date ranges and the first 8 words of each bullet.
5. It checks the reading order of the ordered fields, the page count against the layout, the clickable links, text placed off the page, and tiny text.

Overflow, missing critical text, recall below the target, or a page-count mismatch is a **fail**. Reading-order differences and layout warnings are a **warn**.

## Limits

- Fonts are inlined, so the paged HTML is about 0.6 MB. DOCX references fonts by name and does not embed them.
- A block taller than a page is reported as overflow and is not split. A single paragraph longer than one page has to be shortened.
- Two-column reading order depends on the parser. The check uses pdf.js order, which follows Chromium's paint order.
- DOCX pagination is decided by the word processor, so `pageCount` is `null` for DOCX.
