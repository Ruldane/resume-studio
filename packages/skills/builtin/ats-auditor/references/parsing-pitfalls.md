# Parsing pitfalls and fixes

Reference for `ats-auditor`. Use it to diagnose why the parser report shows missing text, low recall or
order problems. The renderer's measurement remains authoritative; these are explanations and remedies.

## Measured thresholds (defaults)

- Normalized expected-token recall (multiset) >= 0.98.
- 100% of critical fields present: name, email, phone (if provided), primary links, section headings, employer names, titles, employment dates, degree and institution.
- No clipped, off-page or overflowing text.
- Body text no smaller than the template's safe minimum (10 pt default).

## Common causes

| Symptom in parser report | Likely cause | Remedy |
|---|---|---|
| Contact fields missing | Contact details in PDF page header/footer or a text box | Place contact block in body text; use templates that keep header content in the document flow |
| Sidebar text interleaved with experience | Two-column layout read row by row | Use a single-column template (Ledger, Fieldnotes, Index) for ATS channels; keep Contour for human-read channels |
| Dates detached from roles | Dates right-aligned in a separate column or table cell | Keep dates on the same line as title/employer in normal text flow |
| Low recall, garbled characters | Custom font without proper text mapping, ligatures (fi, fl) or symbol fonts | Use allowlisted embedded fonts with full Unicode mapping; disable discretionary ligatures |
| Section headings not recognized | Creative labels ("Where I've made an impact") | Use standard labels: Experience, Projects, Education, Skills, Certifications |
| Skills missing | Skills shown as icons, rating bars or images | Use plain text skill groups |
| Links missing | Link text is an icon or the URL exists only in the annotation | Show readable URL or descriptive text in the body |
| Bullet text merged | Custom bullet glyphs or tables used for alignment | Use real list structures; avoid layout tables |
| Text missing at page bottom | Overflow or clipping from tight margins | Increase page count or adjust spacing within safe ranges; never shrink text below minimum |
| Extra text not visible on the page | Hidden, white or zero-size text | Remove; this is a blocker |

## Format notes

- **PDF**: text must be selectable and in logical reading order. Image-only resumes are never acceptable.
- **DOCX**: use semantic paragraphs and list styles; avoid text boxes, floating shapes and content in headers/footers.
- **Plain text / Markdown**: highest extraction fidelity; useful for portals that ask for pasted resumes.

## ATS-safe layout checklist

Each item below becomes a finding when the report, the extracted text or the draft document shows it failing.
These are layout checks only. The number of pages is never a checklist item, and no item produces a score.

| Item | What to look for | Category | Default severity |
|---|---|---|---|
| Text-based file | PDF text is selectable and complete, or the file is a DOCX; an image-only or scanned file fails | `file_format` | blocker |
| Standard fonts | A common, embedded font with full text mapping; decorative or symbol fonts are a risk | `token_recall` or `small_text` | warning |
| Readable body size | Body text at or above the template's safe minimum (10 pt default) | `small_text` | warning, blocker if clipped |
| Core content outside images | Name, titles, employers, skills and dates never exist only in an image, icon or graphic | `table_or_graphic` | blocker |
| Core content outside headers and footers | Contact details and any experience content sit in the body flow, not in the page header or footer | `header_footer_content` | blocker for contact fields, warning otherwise |
| No tables or columns for core content | Experience, skills and contact details are not laid out in tables, text boxes or multiple columns | `table_or_graphic` or `multi_column` | warning, blocker when the reading order breaks |
| Standard section headings | Experience, Projects, Education, Skills, Certifications, Summary or close equivalents | `unusual_heading` | warning |
| One date format | Every entry uses the same pattern (for example "Jan 2022 to Mar 2024" throughout); mixed numeric and written formats are flagged, and date precision is never invented to make them uniform | `date_format` | warning |
| Contact details in the body | Name, email, phone and primary links appear in the extracted body text | `critical_field_missing` | blocker |

Report an item the inputs cannot show (for example the font family when the report does not list it) as `info`
with the text "not measured". Do not guess. Fixes are design or settings changes plus a re-render; unify date
formats only at the precision the claims already give.

## Keyword coverage formula

```
supported keyword coverage =
  sum(weights of confirmed direct keyword clusters represented naturally in the final resume)
  / sum(weights of confirmed direct eligible clusters)
```

- Weights default to must = 3, preferred = 2, other = 1, user-adjustable with rationale.
- Represented means the canonical term or an accepted alias appears in visible body text within a relevant block.
- Report exact and alias representation separately.
- Requirements graded `unknown`, `missing`, `partial`, `transferable` or `conflicting` are not in the denominator; list them separately. (Transferable evidence can still be described accurately in the resume; it is not counted as keyword coverage.)
- If the denominator is 0, report N/A.

## What not to do

- Do not add hidden or white text, metadata keywords or a pasted job description.
- Do not repeat keywords to increase frequency.
- Do not list technologies the candidate has not used.
- Do not claim compatibility with named vendor systems or report a pass probability.
