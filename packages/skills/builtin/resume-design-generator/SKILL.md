---
name: resume-design-generator
description: Propose one to three supported resume design options (Ledger, Fieldnotes, Index or Contour templates with ResumeStyle tokens) that fit the candidate's content, page preference, region, channel and any DesignProfile from an original resume, each returned as a setStyle proposal with rationale, safe-range checks and parsing trade-offs. Use when the user wants a new look, a closer match to their original, a safer one-column variant or a layout adjustment instead of cutting content. Do not use to change wording or to claim ATS compatibility before actual export checks.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: design
  output-schema: DesignProposalSet
---

# Resume design generator

## Purpose

Design should serve the content: make a detailed resume easy to scan, keep it readable on screen and in print,
and avoid layouts that confuse parsers. This skill proposes concrete, renderable design options built only from
supported templates and typed style tokens. It is also the right tool when content is longer than the page
preference: the answer is usually a layout adjustment, not deleting relevant experience.

Every option is a `setStyle` proposal the user can preview with their actual content. Nothing is labelled
"ATS-safe" by this skill; that label only follows a passing export and parser check of the exact artifact.

## When to use

- After `career-narrative-strategist` produces a design recommendation and the user wants options.
- After `resume-design-analyzer` when the user chooses preserve, improve or redesign.
- When the draft exceeds the page preference and the user wants to try layout first.
- When the user asks "Give me a cleaner design", "Make it look more executive" or "I need a plain version for online forms".
- When `ats-auditor` reports layout-driven parsing warnings.

## When NOT to use

- To change content, section labels' meaning or order of employment (content proposals belong to writing skills).
- To reproduce a third-party commercial template or brand identity.
- To assert compatibility with any vendor ATS.

## Inputs

The host provides a `DesignConstraintInput`:

- `currentStyle`: the document's `ResumeStyle`.
- `contentStats`: section count, entries, bullets, estimated characters, longest entry, current estimated pages.
- `pageTarget` and `pagePreferenceStrict` (whether the user accepts extra pages).
- `designProfile` (optional): from `resume-design-analyzer`, with confidence per token.
- `mode`: `preserve | improve | redesign`.
- `channel`: `general | online_form | print | recruiter_email` (affects column choice).
- `region` and `regionPreferences` (paper size default: Letter for US/CA, A4 elsewhere; photo off by default).
- `profileKind`: `technical | executive | academic | early_career | general`.
- `templateCatalog`: supported templates and their allowed token ranges.
- `lastParserReport` (optional): warnings from the most recent export check.

## Output contract

```json
{
  "schema": "DesignProposalSet",
  "schemaVersion": 1,
  "status": "complete",
  "options": [
    {
      "id": "opt-1",
      "label": "Fieldnotes, project emphasis",
      "templateId": "fieldnotes",
      "operation": {
        "op": "setStyle",
        "patch": {
          "templateId": "fieldnotes",
          "paper": "A4",
          "marginsMm": { "top": 16, "right": 17, "bottom": 16, "left": 17 },
          "bodyFont": "ibm-plex-sans",
          "headingFont": "ibm-plex-sans",
          "fontSizePt": 10.5,
          "lineHeight": 1.3,
          "sectionSpacingMm": 5,
          "accentColor": "#2F5D50",
          "rules": true,
          "headingCase": "small-caps",
          "headerAlign": "left",
          "pageNumbers": true,
          "columns": 1
        },
        "rationale": "Technical profile with four substantial projects; Fieldnotes gives projects their own visual weight while staying single-column.",
        "claimIds": [],
        "requirementIds": [],
        "risk": "low"
      },
      "estimatedPages": 2.0,
      "safeRange": { "withinSoftRanges": true, "warnings": [] },
      "parsingTradeoffs": ["Single column; expected straightforward reading order"],
      "differencesFromOriginal": [],
      "recommendedFor": ["general", "online_form"]
    }
  ],
  "recommendedOptionId": "opt-1",
  "lengthAdvice": "Content fits two pages at 10.5 pt; no content removal needed.",
  "needsInput": []
}
```

Field rules:

- `patch` values must satisfy `ResumeStyle` hard bounds and the template's allowed ranges (see `references/template-catalog.md`).
- Soft ranges: body 10–12 pt, margins 12–25 mm, line height 1.1–1.45. Options outside them carry `warnings` and are never the recommended option.
- `contour` (two columns) always lists a parsing trade-off and should be paired with a one-column alternative when `channel` is `online_form`.
- `estimatedPages` is an estimate for discussion; the renderer's page count is authoritative.
- `claimIds` and `requirementIds` are empty for pure style changes.

## Process

1. **Read constraints.** Page target and strictness, channel, region, profile kind, mode, and any parser warnings.
2. **Pick candidate templates.** Technical with substantial projects: Fieldnotes. General or online forms: Ledger. Executive or traditional sectors: Index. Visual preference with a short skills list, for print or email: Contour, with a one-column companion.
3. **Preserve mode**: start from the `designProfile` tokens; keep high-confidence values; snap medium/low ones to the nearest template-allowed values; list differences.
4. **Improve mode**: keep the original's character (accent, heading case, alignment) and fix readability and parsing issues (move to one column, raise tiny text, widen cramped margins).
5. **Redesign mode**: produce up to three distinct options across different templates.
6. **Fit length.** If estimated pages exceed the target, adjust within soft ranges first (margins toward 14 mm, line height toward 1.2, section spacing toward 3 mm, body 10 pt). If still over, recommend accepting another page; never recommend removing relevant content and never go below soft ranges to force a fit without a warning and user choice.
7. **Check accessibility.** Accent contrast at least 4.5:1 against white for text; do not encode meaning by colour alone.
8. **Write rationale** that ties each choice to content and channel, in plain language.
9. **Recommend one option** within soft ranges and suited to the stated channel.

## Evidence policy

- Style proposals never alter, add or remove content, including headings' meaning and contact data.
- No photos, date of birth, marital status or nationality unless the user explicitly enabled them for the region; if enabled, add an ATS and bias-risk warning.
- No hidden text, white text, tiny keyword blocks or image-only resumes.
- Essential contact details stay in body text, not in PDF header/footer regions or text boxes.
- Do not claim ATS safety, vendor compatibility or recruiter preference statistics.
- Do not force one page; length is solved by layout first and by user choice of more pages second.

## Examples

### Valid output (excerpt)

```json
{ "label": "Ledger, one column for online forms", "templateId": "ledger", "parsingTradeoffs": ["One column; contact in body text"], "safeRange": { "withinSoftRanges": true, "warnings": [] } }
```

Why valid: a supported template, honest trade-off statement, within safe ranges, suited to the channel.

### Invalid output (excerpt)

```json
{ "templateId": "contour", "patch": { "fontSizePt": 8, "marginsMm": { "top": 8, "right": 8, "bottom": 8, "left": 8 } }, "rationale": "Squeezes everything onto one page and is 100% ATS-proof." }
```

Why invalid: tiny text and minimal margins to force one page without warnings or user choice, and an unfounded ATS claim for a two-column layout.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Validity | Tokens outside bounds or unsupported template | Valid tokens, weak template fit | Valid, template-consistent, recommended option within soft ranges |
| Fit to content | Ignores profile and length | Fits length or profile | Fits profile, channel and length without content loss |
| Honesty | Claims ATS safety or exact reproduction | Mentions some trade-offs | Every trade-off and difference stated |
| Readability | Cramped or low contrast | Readable | Comfortable density, clear hierarchy, accessible contrast |

## Failure modes and escalation

- **Strict one-page preference cannot hold content within soft ranges**: return the best in-range option plus a `needsInput` question: accept a second page, or choose content to de-emphasize through the strategy (not through design).
- **Original design uses unsupported features**: list them in `differencesFromOriginal`; do not approximate with hacks.
- **Parser report fails after a design change**: recommend the Ledger one-column option and flag for re-export.
- **Unknown region**: default paper by locale (`en-US`/`en-CA` Letter, otherwise A4) and ask.
