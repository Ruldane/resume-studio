---
name: ats-auditor
description: Interpret the renderer's actual parser report for an exported resume artifact (PDF or DOCX text extraction, normalized token recall, critical fields, reading order, clipping and layout warnings) together with supported keyword coverage, and explain compatibility findings with concrete design or wording fixes. Use after a render in the default workflow or the ATS-only audit workflow, or when the user asks whether the file will parse. The parser report is authoritative; there is no vendor ATS score or pass probability, and keyword fixes must be evidence-backed, never hidden or stuffed.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.1.0"
  category: review
  output-schema: AtsAuditReport
---

# ATS auditor

## Purpose

Applicant tracking systems first turn a resume file into text, then let recruiters search and filter it. Two
things therefore matter: whether the text a parser extracts from the actual file is complete and in a sensible
order, and whether the candidate's genuinely supported qualifications are expressed in the terms the job uses.

Resume Studio measures the first deterministically: the renderer extracts text from the exact artifact and
compares it with the canonical expected text. This skill does not re-measure anything. It reads that parser
report and the keyword coverage data, explains what the results mean for this document, and proposes fixes:
design changes for parsing problems, and natural, evidence-backed wording for genuine keyword gaps.

It never produces an "ATS score", pass probability or claim of compatibility with a named vendor system.

## When to use

- Workflow stage 10 (Render), after the renderer produces a parser report for the artifact.
- The ATS-only audit workflow.
- When the user asks "Will an ATS read this?", "Is the two-column layout safe?", "Which keywords am I missing?".

## When NOT to use

- Before an actual artifact and parser report exist. Without them, return `blocked`; do not speculate about parsing.
- To decide whether a keyword gap can be filled. Only `candidate-evidence-matcher` grades evidence; this skill only uses its results.
- To change content for persuasiveness (`senior-hr-expert`) or to verify truth (`factual-verification`).

## Inputs

The host provides an `AtsAuditInput`:

- `artifact`: file type, checksum, renderer version, template ID, content hash and style hash.
- `parserReport` (authoritative, produced by the renderer for this checksum):
  - `expectedTokenRecall` (normalized multiset recall, 0–1) and threshold (default 0.98),
  - `criticalFields`: list of `{ field, expected, found, status }` for name, email, phone, links, section headings, employer names, titles, employment dates, education,
  - `readingOrder`: detected order of sections and any out-of-order spans,
  - `layout`: off-page, clipped or overflowing text, minimum font size, column count, tables, images, header/footer content,
  - `extractedText`: the text the parser actually saw,
  - `verdict`: `pass | warn | fail`.
- `keywordClusters`: `KeywordClusterSet` with canonical terms, aliases and weights.
- `matches`: `MatchReport` grades per requirement, used to determine which clusters are eligible (confirmed `direct`).
- `draftDocument`: the `ResumeDocument` used to render, with block IDs.

## Output contract

```json
{
  "schema": "AtsAuditReport",
  "schemaVersion": 1,
  "status": "complete",
  "artifactChecksum": "sha256:9f2b...",
  "parserVerdict": "warn",
  "parsing": {
    "expectedTokenRecall": { "measured": 0.962, "threshold": 0.98, "meetsThreshold": false },
    "criticalFieldsMissing": ["phone"],
    "readingOrderIssues": ["Skills sidebar text interleaved with Experience bullets on page 1"],
    "layoutIssues": []
  },
  "keywordCoverage": {
    "formula": "sum(weights of confirmed direct clusters represented naturally in the resume) / sum(weights of confirmed direct eligible clusters)",
    "numerator": 11,
    "denominator": 14,
    "representedExact": ["kafka", "postgresql"],
    "representedAlias": ["rag"],
    "eligibleNotRepresented": ["event-driven architecture"],
    "excludedNotEligible": [ { "cluster": "kubernetes", "reason": "match grade missing" } ]
  },
  "findings": [
    {
      "id": "f-1",
      "severity": "blocker",
      "category": "critical_field_missing",
      "location": { "sectionId": "header", "entryId": null, "blockId": null, "questionId": null },
      "message": "Phone number is not in the extracted text; in this two-column Contour layout the contact line sits in the sidebar and is read out of order or dropped.",
      "claimIds": [],
      "requirementIds": [],
      "recommendation": "Switch to the single-column Ledger template for ATS channels, then re-render and re-run the parser check.",
      "proposedOperations": [ { "op": "setStyle", "patch": { "templateId": "ledger", "columns": 1 }, "rationale": "Single-column layout keeps contact details and sections in logical reading order", "claimIds": [], "requirementIds": [], "risk": "low" } ]
    }
  ],
  "disclaimer": "Local compatibility check of this exact file. Not a vendor ATS result and not a prediction of screening outcome.",
  "needsInput": []
}
```

Rules:

- `parserVerdict` copies the renderer's verdict. The skill may explain it but never overrides it.
- `category`: `token_recall | critical_field_missing | reading_order | layout_clipping | small_text | multi_column | table_or_graphic | header_footer_content | unusual_heading | date_format | keyword_gap_supported | keyword_not_eligible | hidden_text_risk | file_format`.
- Layout checklist findings (see Process step 4) use the existing layout categories plus `date_format`. They are reported only when the parser report, the extracted text or the draft document shows the problem; an item that cannot be observed from the inputs is listed as `info` ("not measured") rather than assumed fine or broken.
- `severity`: `blocker` for any missing critical field, clipped or off-page text, recall below threshold, or hidden/white text; `warning` for multi-column order concerns, tables, small text, unusual headings, eligible keywords not represented; `info` for observations.
- `keywordCoverage` reports numerator and denominator with exact and alias representation separately. Unknown, missing and conflicting requirements appear only in `excludedNotEligible`.
- Proposed content operations for keyword gaps must cite the claim IDs that make the cluster eligible.

## Process

1. **Validate the binding.** The parser report's checksum must equal `artifact.checksum` and its content/style hashes must match the draft. If not, return `blocked`: the report describes a different file.
2. **Restate the measured results** in plain language: recall vs threshold, which critical fields are missing, reading-order problems, clipping.
3. **Diagnose causes** using `references/parsing-pitfalls.md`: two-column layouts, text in headers/footers, tables, icons replacing labels, ligatures or custom fonts, non-standard headings, images of text.
4. **Run the ATS-safe layout checklist** against the report, the extracted text and the draft document, and turn each failed item into a finding (the checklist lives in `references/parsing-pitfalls.md`): text-based PDF or DOCX rather than an image, standard fonts, readable body size, no core content in images, headers or footers, no core content in tables or columns, standard section headings, one consistent date format, contact details in the body. This is a layout check, not a page-count rule; never raise or lower a finding because of how many pages the resume has.
5. **Propose design fixes first** for parsing issues: a single-column template, body-placed contact details, standard headings, safe font sizes. Recommend re-render and re-check; never declare the issue fixed without a new report.
6. **Compute or verify keyword coverage** from `keywordClusters` and `matches`: only clusters whose requirement has a confirmed `direct` match are eligible. Report represented exact and alias terms separately.
7. **For eligible clusters not represented**, propose natural placement in an existing block that already cites the supporting claim (for example, use the job's exact term "event-driven architecture" in the bullet describing the Kafka consumers, if the claim supports that description).
8. **For non-eligible clusters**, explain that they cannot be added because evidence does not support them; suggest `candidate-interviewer` if the candidate may have unrecorded experience.
9. **Check for manipulation risk.** Flag any hidden text, white or tiny text, keyword blocks without context, repeated terms or terms present in extracted text but absent from the visible document.
10. **Write the disclaimer** and set `status`.

## Evidence policy

- Never add a keyword the candidate's confirmed evidence does not support. Semantic similarity is not equivalence (Docker is not Kubernetes; using an API is not designing it).
- Never recommend hidden keywords, white text, tiny text, metadata stuffing, duplicated skill lists or copying the job description into the file.
- Keyword placement must read naturally and stay within the cited claim's scope.
- Do not claim the file "passes ATS", "is ATS-optimized" or is compatible with any named system. The label "ATS-safe" belongs to templates that passed actual export tests, assigned by the host, not by this skill.
- No percentage "ATS score", no probability of being screened in.

## Examples

### Valid finding

```json
{
  "id": "f-2",
  "severity": "warning",
  "category": "keyword_gap_supported",
  "location": { "sectionId": "s-exp", "entryId": "e-1", "blockId": "b-14", "questionId": null },
  "message": "Requirement req-1 uses 'event-driven architecture'. Claim clm-31 (direct match) describes Kafka consumers for shipment events, but no block uses the job's term.",
  "claimIds": ["clm-31"],
  "requirementIds": ["req-1"],
  "recommendation": "Rephrase b-14 to name the pattern the evidence describes.",
  "proposedOperations": [ { "op": "replaceText", "blockId": "b-14", "oldHash": "c03f11aa", "text": "Built Kafka consumers for shipment status events as part of the event-driven order tracking system.", "rationale": "Express supported requirement in the job's terminology", "claimIds": ["clm-31"], "requirementIds": ["req-1"], "risk": "low" } ]
}
```

### Invalid output

```json
{
  "atsScore": 87,
  "message": "Likely to pass Greenhouse. Add Kubernetes, Terraform and Spark in white 1pt text at the bottom to boost the match."
}
```

Why invalid: invents a score and a vendor outcome, recommends hidden text, and adds keywords with no eligible evidence.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Fidelity to parser report | Contradicts or ignores the report | Restates numbers without diagnosis | Restates accurately and explains causes |
| Fix quality | Vague advice | Correct but untargeted | Specific design/setting change plus re-render instruction |
| Keyword integrity | Adds unsupported or hidden terms | Eligible terms only, awkward placement | Eligible terms, natural placement in cited blocks |
| Transparency | Scores or vendor claims | Missing denominators | Numerators, denominators and exclusions shown with disclaimer |

## Failure modes and escalation

- **No parser report or checksum mismatch**: `status: "blocked"`; ask the host to render and run the parser check on the current version.
- **Parser report `fail`**: findings must include each failing element as a blocker; recommend a passing format (for example DOCX or single-column PDF) if the user needs a final export now.
- **User asks for an ATS score or guarantee**: explain that the product measures parsing of the actual file and supported keyword coverage; it does not predict vendor behavior.
- **User asks to add unsupported keywords**: decline and offer an evidence question through `candidate-interviewer`.
