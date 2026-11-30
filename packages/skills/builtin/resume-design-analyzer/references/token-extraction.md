# Token extraction heuristics

Reference for `resume-design-analyzer`. Converts measured layout data into `ResumeStyle` tokens.

## Units

- PDF user space: 1 pt = 1/72 inch = 0.3528 mm.
- A4 = 595.28 x 841.89 pt (210 x 297 mm). US Letter = 612 x 792 pt (215.9 x 279.4 mm). Tolerance ±2 pt.
- Round margins to 0.5 mm, font sizes to 0.5 pt, line height to 0.05.

## Margins

1. For each page, take the minimum x0 and y0 and maximum x1 and y1 over text runs and graphics, excluding page-number runs and full-bleed backgrounds.
2. Margin = distance from page edge to that box.
3. Use the median across pages. If pages differ by more than 3 mm, confidence `medium` and report the range.
4. Full-bleed sidebars or header bands: margin is measured from the text inside the band; record the band as an unsupported or template-specific feature.

## Body font size

- Collect runs in regions the structure marks as paragraph or bullet.
- Weight each size by character count; the mode is the body size.
- Sizes within 0.25 pt are merged (rendering jitter).

## Line height

- Baseline gaps between consecutive lines of the same paragraph (same x0 ±2 pt, gap < 2 x font size).
- Line height = median gap / body size. Typical values 1.1–1.45.

## Section spacing

- Vertical gap between the last line of one section and the top of the next heading, minus one line gap.
- Convert to mm; clamp report to schema bounds 1–14 mm, keeping the measured value in `basis` if clamped.

## Font mapping

Allowlist: `source-serif-4`, `source-sans-3`, `ibm-plex-sans`, `ibm-plex-serif`.

| Original family (examples) | Mapping | Confidence |
|---|---|---|
| Source Serif, Source Serif Pro | source-serif-4 | high |
| Source Sans, Source Sans Pro | source-sans-3 | high |
| IBM Plex Sans / Serif | ibm-plex-sans / ibm-plex-serif | high |
| Georgia, Cambria, Times, Garamond, Palatino, Minion | source-serif-4 (humanist/transitional serif) or ibm-plex-serif (more geometric) | medium |
| Calibri, Arial, Helvetica, Open Sans, Lato, Roboto | source-sans-3 | medium |
| Inter, Segoe UI, SF Pro, Montserrat, Futura | ibm-plex-sans | medium |
| Unknown or subset-renamed (e.g. ABCDEF+Font1) | Decide by glyph metrics if available, else source-sans-3 | low |

Never embed the original font; licensing is not established.

## Accent colour

- Gather colours of heading runs, rule lines and name; ignore near-black (all channels < 0x30) and greys with channel spread < 0x10.
- The most frequent remaining colour is the accent. Report contrast ratio against white; below 4.5:1 for text, add a warning.
- If no accent exists, use `#1F1F1F` with confidence `high` and note "monochrome".

## Columns

- Cluster text-run x0 values on each page (gap threshold ~20 mm). Two stable clusters with interleaved y-ranges across most pages: two columns.
- A narrow cluster (< 40% width) with contact or skills content: sidebar; `columns: 2`.
- Report reading-order confidence from the extractor; two columns always carry a parsing-risk warning.

## Headings

- Runs with larger size or bolder weight than body, short (< 40 characters), followed by body text.
- Case: all letters uppercase means `upper`; small caps flag or uppercase at smaller size means `small-caps`; else `title`.
- Alignment from run centre vs page centre (±5 mm = centred).
- Rules: a horizontal line within 4 mm below or above a heading on most headings.

## Unsupported-by-default features

| Feature | Handling |
|---|---|
| Photo | Omitted; optional per region by user choice, with ATS warning |
| Icons in place of words (phone, email glyphs) | Replaced by text labels |
| Skill bars, stars, pie charts | Replaced by text skill groups |
| Layout tables and text boxes | Replaced by flow layout |
| Background shading, gradients | Not reproduced |
| Header/footer contact block | Moved into body text (parsing reliability) |
| More than two font families | Body and heading only |
