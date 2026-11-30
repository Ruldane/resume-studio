---
name: resume-design-analyzer
description: Analyze the deterministic layout extraction of a candidate's original resume (PDF geometry, fonts, colours, rules, columns, headings, margins, or DOCX styles and section properties) and produce a DesignProfile of confidence-tagged ResumeStyle tokens, unsupported features, the closest supported template and parsing risks. Use when a user uploads an existing resume and wants to keep, reconstruct, improve or redesign its look. Do not use to judge content, to render documents or to claim pixel-perfect reproduction.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: design
  output-schema: DesignProfile
---

# Resume design analyzer

## Purpose

Many candidates have a resume design they like. This skill reads what the deterministic extractor measured on
that original file and translates it into Resume Studio's typed design tokens, with an honest confidence level
for each token and a clear list of what cannot be reproduced. The goal is a faithful, editable approximation in a
supported template, not a promise of a pixel-perfect copy.

The skill interprets measurements; it does not measure. Page size, bounding boxes, font names and sizes,
colours and rule lines come from the renderer's extraction report (SPEC §13.2). If a vision analysis was run with
the user's explicit consent, it may add style observations, always at lower confidence than measured values.

## When to use

- The user uploads a PDF or DOCX resume and chooses "Keep my design", "Improve my design" or "Redesign".
- Before `resume-design-generator`, to provide the preserve/improve baseline.
- When the user asks "Why does my exported CV look different from my original?".

## When NOT to use

- To evaluate wording, content or evidence (review skills do that).
- To render or export anything (the renderer does; this skill only proposes tokens).
- On image-only resumes without an extraction report; return `needs_input` asking for a text-based file or consent for OCR.
- To reproduce third-party copyrighted templates or brand assets; map to supported templates instead.

## Inputs

The host provides a `DesignSourceInput`:

- `sourceId`, `fileKind` (`pdf | docx`), `extractorVersion`.
- `pages`: page width and height (points), count.
- `textRuns`: positioned runs with bounding box, font name, size, weight, style, colour.
- `graphics`: rule lines, filled rectangles, images (position, size), with colours.
- `docxStyles` (DOCX only): paragraph and character styles, section margins, columns, list definitions.
- `structure`: extractor's guess of headings, sections, columns and reading order with confidence.
- `visionObservations` (optional, consent-gated): style notes from a vision model.
- `supportedTemplates`: catalogue of `ledger | fieldnotes | index | contour` with token ranges.

## Output contract

```json
{
  "schema": "DesignProfile",
  "schemaVersion": 1,
  "status": "complete",
  "sourceId": "src-77",
  "tokens": {
    "paper": { "value": "A4", "confidence": "high", "basis": "measured 595x842 pt" },
    "marginsMm": { "value": { "top": 15, "right": 16, "bottom": 15, "left": 16 }, "confidence": "high", "basis": "text bounding boxes, all pages" },
    "bodyFont": { "value": "source-serif-4", "confidence": "medium", "basis": "embedded 'Georgia' not in allowlist; mapped to closest serif", "originalFont": "Georgia" },
    "headingFont": { "value": "source-sans-3", "confidence": "medium", "basis": "embedded 'Helvetica-Bold'; mapped to closest sans" },
    "fontSizePt": { "value": 10.5, "confidence": "high", "basis": "modal size of body runs" },
    "lineHeight": { "value": 1.25, "confidence": "medium", "basis": "median baseline gap / font size" },
    "sectionSpacingMm": { "value": 5, "confidence": "medium", "basis": "gap above headings" },
    "accentColor": { "value": "#1F4E79", "confidence": "high", "basis": "heading and rule colour" },
    "rules": { "value": true, "confidence": "high", "basis": "horizontal lines under headings" },
    "headingCase": { "value": "upper", "confidence": "high", "basis": "heading text all caps" },
    "headerAlign": { "value": "center", "confidence": "high", "basis": "name centred on page" },
    "pageNumbers": { "value": false, "confidence": "high", "basis": "no numeric footer runs" },
    "columns": { "value": 2, "confidence": "medium", "basis": "left sidebar 55 mm wide with skills and contact" }
  },
  "closestTemplate": { "templateId": "contour", "fit": "good | partial | poor", "differences": ["sidebar background shading not supported"] },
  "unsupportedFeatures": [
    { "feature": "profile photo", "handling": "omitted by default; user may enable per region with ATS warning" },
    { "feature": "skill rating bars", "handling": "replaced with text skill groups" }
  ],
  "parsingRisks": [
    { "severity": "warning", "message": "Contact details are inside the sidebar; reading order may place them after experience." }
  ],
  "safeRangeWarnings": [],
  "needsInput": []
}
```

Field rules:

- Each token value must be valid for `ResumeStyle` (hard bounds: margins 8–40 mm, font size 8–14 pt, line height 1.0–1.8, section spacing 1–14 mm; fonts from the allowlist; colour as `#RRGGBB`; columns 1 or 2).
- `confidence`: `high` (directly measured, consistent across pages), `medium` (derived or mapped), `low` (vision-only or inconsistent). Vision-only tokens are never `high`.
- Values outside the soft safe ranges (10–12 pt body, 12–25 mm margins, 1.1–1.45 line height) are kept as measured and listed in `safeRangeWarnings`.
- Fonts outside the allowlist are mapped to the closest allowed family and reported via `originalFont`; the original is never embedded.

## Process

1. **Validate input.** Confirm extraction report exists and matches the `sourceId`. Image-only or empty extraction: `needs_input`.
2. **Paper and margins.** Read page size; compute margins from the minimum text and graphic bounding boxes across pages, ignoring page numbers. Round to 0.5 mm.
3. **Typography.** Body size is the modal size of runs in paragraph and bullet regions; heading size and weight come from runs the structure marks as headings. Map fonts using `references/token-extraction.md`.
4. **Line height and spacing.** Median baseline-to-baseline gap within paragraphs divided by font size; section spacing from the gap above headings.
5. **Colour and rules.** Accent is the most common non-black text or rule colour used on headings; check contrast against white.
6. **Layout.** Detect columns from x-position clusters of text runs; identify sidebars; record reading-order confidence.
7. **Heading style.** Case, alignment and any rule lines.
8. **Unsupported features.** Photos, icons, rating bars, tables for layout, text boxes, background shading, multiple fonts beyond two families.
9. **Closest template.** Compare tokens with each supported template's ranges and structure; choose the best fit and list differences.
10. **Parsing risks.** Two columns, contact in header/footer or text boxes, tables, icons replacing words, tiny text, unusual headings.

## Evidence policy

- This skill handles design only; it never reads content for claims and never changes text.
- Report measured values as measured; mark mapped and inferred values with lower confidence and their basis.
- Do not claim the result will look identical; state differences.
- A photo, date of birth or other personal detail in the original is reported as an unsupported-by-default feature, not carried into the profile; enabling it is a user choice.
- No ATS-safety claim is made here; only actual export and parser checks can establish compatibility.

## Examples

### Valid output (excerpt)

```json
{ "fontSizePt": { "value": 9, "confidence": "high", "basis": "modal body size 9 pt" }, "safeRangeWarnings": ["Body text 9 pt is below the recommended 10–12 pt; consider 10 pt for readability and parsing."] }
```

Why valid: keeps the measured value, gives the basis and warns rather than silently changing it.

### Invalid output (excerpt)

```json
{ "bodyFont": { "value": "Georgia", "confidence": "high" }, "closestTemplate": { "templateId": "contour", "fit": "good", "differences": [] }, "note": "Will be pixel-perfect and ATS-safe." }
```

Why invalid: `Georgia` is not in the font allowlist, a mapped font cannot be high confidence, differences are hidden, and the note promises pixel-perfect output and ATS safety.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Token validity | Values outside schema bounds | Valid but no basis | Valid, with basis and calibrated confidence |
| Fidelity | Misreads layout (columns, alignment) | Main structure right | Structure, typography and colour all match measurements |
| Honesty | Promises exact reproduction | Notes some differences | Every unsupported feature and difference listed |
| Risk reporting | No parsing risks noted | Generic warnings | Specific risks tied to measured layout |

## Failure modes and escalation

- **Inconsistent pages** (different margins per page): use the dominant value, confidence `medium`, list the variation.
- **Scanned PDF**: `needs_input`; offer local OCR only with consent and mark all tokens `low`.
- **More than two font families**: map body and heading only; list the rest as unsupported.
- **Extraction report from a different source hash**: `blocked`.
