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
