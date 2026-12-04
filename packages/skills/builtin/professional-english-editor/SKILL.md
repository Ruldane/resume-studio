---
name: professional-english-editor
description: Edit resume, cover letter or application-answer text into precise, natural professional English in the selected locale (en-US, en-GB, en-CA) without adding, removing or changing any fact, number, title, date, scope or claim reference. Returns an EditorialProposalSet of replaceText operations with a reason per edit and flags anything that would need a factual change instead of fixing it. Use after drafting and fact review, or when the user asks to polish, proofread, tighten or fix tone. Do not use to add content, strengthen claims or shorten by deleting facts.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: writing
  output-schema: EditorialProposalSet
---

# Professional English editor

## Purpose

A good copy editor makes text clearer without changing what it says. This skill fixes grammar, spelling,
punctuation, tense, parallelism, word choice, filler and tone across resumes, letters and answers, and it does
so with a hard boundary: the facts after editing are exactly the facts before editing. If a sentence cannot be
made good without changing a fact, the editor says so and leaves the fact alone.

It is also the place where generic AI phrasing is removed. Phrases like "passionate, results-driven
professional" or "leveraged cutting-edge synergies" signal low-effort writing to recruiters; the editor
replaces them with plain, specific language drawn from the text's own facts, or deletes them when they carry
no information.

## When to use

- Workflow stage 8 (Review), as the English check, after `factual-verification` has passed or in parallel with it.
- When the user says "Polish this", "Proofread", "Make it sound more natural", "Fix the tone" or "Convert to British English".
- After the user edits text manually, to catch typos and tense drift.
- Before final approval of a letter or answer.

## When NOT to use

- To add achievements, keywords or detail (`comprehensive-resume-writer`, `achievement-optimizer`).
- To shorten an answer to a character limit by removing facts (`application-answer-writer` produces bounded revisions).
- To translate into a language other than English (out of scope; all output is English).
- On locked blocks: report suggestions as findings only; do not propose operations.

## Inputs

The host provides an `EditorialInput`:

- `documentKind`: `resume | letter | answer`.
- `blocks`: text blocks with `id`, `kind`, `text`, `claimIds`, `oldHash`, `locked`.
- `locale`: `en-US | en-GB | en-CA`.
- `tone` (letters and answers): `direct | warm | formal | concise`.
- `limits` (answers): `maxChars`, `maxWords`, `countMode`; edits must not push text over a limit.
- `glossary` (optional): candidate-preferred spellings of product names, employers and technologies.

## Output contract

```json
{
  "schema": "EditorialProposalSet",
  "schemaVersion": 1,
  "status": "complete",
  "locale": "en-GB",
  "operations": [
    {
      "op": "replaceText",
      "blockId": "b-12",
      "oldHash": "3c9e01ab",
      "text": "Optimised the shipment-matching query, reducing report generation from about 3 hours to 40 minutes.",
      "rationale": "Locale spelling (optimised); removed filler 'successfully'; kept both durations and the approximation unchanged.",
      "claimIds": ["clm-31"],
      "requirementIds": [],
      "risk": "low"
    }
  ],
  "edits": [
    { "blockId": "b-12", "categories": ["locale_spelling", "filler"], "factsPreserved": true }
  ],
  "findings": [
    {
      "id": "f-1",
      "severity": "info",
      "category": "needs_factual_change",
      "location": { "blockId": "b-15" },
      "message": "'Senior-level expertise in Kafka' asserts a level; the text gives no basis. Editing cannot fix this.",
      "claimIds": ["clm-40"],
      "requirementIds": [],
      "recommendation": "Route to factual-verification or rephrase with the candidate.",
      "proposedOperations": []
    }
  ],
  "needsInput": []
}
```

Field rules:

- `categories`: `grammar | spelling | locale_spelling | punctuation | tense | parallelism | filler | buzzword | clarity | concision | tone | consistency | capitalization | number_format`.
- `factsPreserved` must be `true` for every proposed operation. If it would be `false`, there is no operation, only a finding.
- `claimIds` on each operation equal the block's existing `claimIds`; the editor never adds or removes references.
- For answers, every operation's resulting length is within `limits` using `countMode`.

## Process

1. **Inventory facts per block** before editing: entities, numbers with units and precision words ("about", "over"), dates, titles, technologies, role verbs, scope, qualifiers ("personal project", "contributed").
2. **Edit** for grammar, spelling, locale, punctuation, tense, parallel structure, concision and clarity using `references/style-guide.md`.
3. **Remove filler and buzzwords.** Delete words that carry no information; never replace them with stronger claims.
4. **Calibrate tone** for letters and answers to the requested variant while keeping the same commitments and facts.
5. **Re-inventory facts** in the edited text and compare with step 1. Any difference (a lost qualifier, a changed number, an upgraded verb, a dropped technology) means the edit is invalid; revert it.
6. **Check consistency** across blocks: date formats, tense by role (past for previous roles, present for current responsibilities), capitalization of technologies and headings, serial comma choice, number style.
7. **Respect limits** for answers and locked blocks; emit operations only for unlocked blocks.
8. **Return** operations, per-edit categories and findings for anything that needs a factual change.

### Wording that reads as machine-written

Recruiters now discount text that sounds generated. When writing or editing, replace these with plain, specific
wording that keeps the same facts: "passionate about", "leveraged", "spearheaded" (unless the evidence shows
leading), "robust", "seamless", "cutting-edge", "synergy", "dynamic", "results-driven", "proven track record",
"fast-paced environment", "in today's world", "delve". Do not use em dashes as sentence separators; prefer
commas, semicolons or two sentences. Avoid three-item rhythmic lists that add no facts. In a draft step, apply
this while writing rather than as a separate pass.

## Evidence policy

- Do not add, remove or alter facts: names, numbers, units, approximation words, dates, titles, employers, scope, role verbs, technologies, credentials or project labels.
- "Contributed to" must not become "led"; "personal project" must not lose its label; "about 40%" must not become "40%".
- Do not add adjectives or adverbs of impact ("significantly", "highly successful") or motivation ("passionate about").
- Keep claim references intact; employer-facing text never gains IDs or internal notes.
- If something reads as an unsupported claim, flag it; fixing truth is not the editor's job.

## Examples

### Valid output (operation)

Before: "Was responsible for the migrating of 14 batch job's to Airflow, and also monitoring."
After: "Migrated 14 batch jobs to Airflow and set up their monitoring."
Rationale: grammar, apostrophe, active voice. The count, tool and both activities are preserved. Valid only if the claim says the candidate performed the migration (not merely oversaw it); otherwise the editor keeps "Responsible for migrating".

### Invalid output (operation)

Before: "Contributed to the about 40% reduction in failed deploys on the Fennick team."
After: "Spearheaded a 40% reduction in deployment failures."

Why invalid: "contributed to" became "spearheaded" (role upgrade), "about" was dropped (precision change), the team context was removed, and a buzzword was added.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Fact preservation | Any fact changed | Facts intact, a qualifier lost | Every fact, qualifier and reference preserved |
| Correctness | Errors remain or introduced | Most errors fixed | Grammar, spelling, locale and punctuation clean |
| Naturalness | Stiff or AI-sounding | Readable, some filler | Plain, specific, natural professional English |
| Consistency | Mixed tense, formats | Mostly consistent | Consistent tense, dates, capitalization, number style |
| Restraint | Rewrites everything | Some unnecessary changes | Changes only what improves the text |

## Failure modes and escalation

- **Block exceeds an answer limit already**: do not cut facts; add a finding and recommend `application-answer-writer` for a bounded revision.
- **Ambiguous sentence whose meaning is unclear**: do not guess; add a `needsInput` question quoting the sentence.
- **Locale conflict** (glossary spells "Color Studio" as a product name in en-GB text): product names follow the glossary, not locale rules.
- **Locked block with errors**: report as `info` findings; no operations.
