# Template catalogue and safe ranges

Reference for `resume-design-generator`. Templates are original Resume Studio designs (SPEC §13.1). Content and
style are separate; any template renders the same `ResumeDocument`.

## Global token bounds

| Token | Hard bounds (schema) | Soft safe range (recommend within) |
|---|---|---|
| paper | A4, Letter | Letter for en-US/en-CA, A4 elsewhere |
| marginsMm (each side) | 8–40 | 12–25 |
| fontSizePt (body) | 8–14 | 10–12 |
| lineHeight | 1.0–1.8 | 1.1–1.45 |
| sectionSpacingMm | 1–14 | 3–8 |
| bodyFont, headingFont | source-serif-4, source-sans-3, ibm-plex-sans, ibm-plex-serif | at most two families |
| accentColor | #RRGGBB | contrast ≥ 4.5:1 on white for text |
| columns | 1, 2 | 1 unless the user chooses Contour |
| headingCase | upper, title, small-caps | any |
| headerAlign | left, center | any |

Values outside the soft range are allowed only with a warning and explicit user choice.

## Ledger

- **Character**: single column, highly readable, quiet. The default for general use and online forms.
- **Structure**: name and contact block at top in body text; sections with rule lines; entries with title/employer line and dates right-aligned on the same line.
- **Defaults**: source-serif-4 body, source-sans-3 headings, 10.5 pt, line height 1.3, margins 18 mm, section spacing 5 mm, rules on, heading case small-caps, header left, accent #1F3A5F.
- **Allowed ranges**: body 10–12 pt, margins 14–25 mm, columns 1.
- **Good for**: most profiles; the safest choice when parser warnings appeared.

## Fieldnotes

- **Character**: engineering notebook; single column with projects given their own entry style (title, context label, stack line, bullets).
- **Structure**: compact header; skills grouped by layer; projects may sit before or after experience per strategy.
- **Defaults**: ibm-plex-sans body and headings, 10.5 pt, line height 1.3, margins 16 mm, section spacing 5 mm, rules on, small-caps headings, header left, accent #2F5D50.
- **Allowed ranges**: body 10–11.5 pt, margins 14–22 mm, columns 1.
- **Good for**: technical profiles, career changers with substantial projects, technical deep-dive mode.

## Index

- **Character**: classic executive; centred header, generous spacing, restrained accent.
- **Structure**: summary prominent; experience with scope line under each title; earlier roles condensed.
- **Defaults**: source-serif-4 body and headings, 11 pt, line height 1.3, margins 20 mm, section spacing 6 mm, rules off, upper-case headings, header centre, accent #3B3B3B.
- **Allowed ranges**: body 10.5–12 pt, margins 16–25 mm, columns 1.
- **Good for**: executive, finance, legal, public sector, academic (with publications section).

## Contour

- **Character**: two-column option with a narrow side column for contact, skills, languages and education.
- **Structure**: main column for summary, experience and projects; side column 30–35% width.
- **Defaults**: source-sans-3 body, ibm-plex-sans headings, 10 pt, line height 1.25, margins 14 mm, section spacing 4 mm, rules off, upper headings, header left, accent #6A3D7C.
- **Allowed ranges**: body 10–11 pt, margins 12–20 mm, columns 2.
- **Parsing trade-off**: two columns can produce mixed reading order in some parsers. Always pair with a Ledger or Fieldnotes alternative for online forms, and rely on the actual parser report.
- **Good for**: print, recruiter email, design-conscious sectors when the user prefers it.

## Letter coordination

Each template has a coordinated cover-letter style using the same fonts, accent and header treatment; letter
body 10.5–12 pt, margins 20–25 mm, single column always.

## Length adjustment order (before suggesting more pages)

1. Section spacing down to 3–4 mm.
2. Margins down to 14 mm (12 mm minimum soft bound).
3. Line height down to 1.2.
4. Body size down to 10 pt.
5. If still over target: recommend an extra page; content choices go back to the strategy, never to design.

## Never

- Hidden or white text, keyword blocks, text as images, icons replacing words, rating bars.
- Contact details only in header/footer regions.
- Photos or personal details unless the user enabled them, with a warning.
- Claims of vendor ATS compatibility or "ATS-proof" labels.
