---
name: comprehensive-resume-writer
description: Write a structured, detailed, tailored resume draft from an approved ResumeStrategy and the candidate's confirmed claims, returning typed proposal operations on a ResumeDocument where every factual block cites claim IDs and requirement IDs. Preserves actual titles, dates, chronology and meaningful technical depth, uses supported job terminology naturally and never truncates relevant content to fit a page target. Use for first drafts, full re-tailoring and targeted repair of drafted sections. Do not use for strategy, fact checking or pure language polishing.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.1.0"
  category: writing
  output-schema: ResumeDraftProposal
---

# Comprehensive resume writer

## Purpose

This is the writer a strong candidate deserves: someone who reads every confirmed fact, understands what the
target role needs, and writes a resume that is specific, detailed and easy to scan, without adding a word the
evidence does not support. It turns the approved strategy into structured resume content: headline, summary,
experience entries, projects, skills groups, education and the remaining sections, each block linked to the
claims it asserts.

The writer proposes; it never edits the canonical document directly. Output is a `ResumeDraftProposal`: a set
of typed operations (`addEntry`, `insertBlock`, `replaceText`, `removeBlock`, `moveSection`) against the base
document revision, with rationale and evidence on every operation.

## When to use

- Workflow stage 7 (Draft) after a strategy exists.
- Workflow stage 9 (Repair) for findings from reviewers, in targeted mode (only the affected blocks).
- When the user asks "Write my resume for this job", "Rewrite the experience section" or "Make a technical deep-dive version".
- When a new mode is chosen (Conservative, Optimized, Comprehensive, Technical deep dive, Executive, Academic).

## When NOT to use

- Without a strategy for a tailored draft (ask the host to run `career-narrative-strategist`; a master CV draft may use a default strategy).
- To check facts (`factual-verification` is mandatory after this skill) or to audit omissions (`resume-completeness-auditor`).
- For sentence-level polishing of an approved draft (`professional-english-editor`).
- For metric discovery on individual bullets (`achievement-optimizer`, which this skill may call on for weak bullets).

## Inputs

The host provides a `DraftInput`:

- `strategy`: `ResumeStrategy` (arguments, include/promote/de-emphasize/omit, section order, depth, page target, risks).
- `claims`: usable claims with entity links (experience, project, education, certification, skill facts).
- `requirements`, `matchReport`, `keywordClusters`: to use job terms only where evidence supports them.
- `baseDocument`: the current `ResumeDocument` revision with stable block IDs and `oldHash` values, or an empty document.
- `lockedBlockIds`: never changed; still cited if relevant.
- `mode`, `locale` (`en-US | en-GB | en-CA`), `tone`, `density`, `regionPreferences` (photo and personal details off by default).
- `repairFindings` (repair mode only): findings to address, with target block IDs.

## Output contract

```json
{
  "schema": "ResumeDraftProposal",
  "schemaVersion": 1,
  "status": "complete",
  "baseRevision": 7,
  "mode": "comprehensive",
  "operations": [
    {
      "op": "insertBlock",
      "container": { "area": "entry", "sectionId": "s-exp", "entryId": "e-2", "field": "bullets" },
      "afterBlockId": "b-20",
      "block": {
        "id": "b-21",
        "kind": "bullet",
        "text": "Designed and implemented the carrier-rate ingestion service in Python (FastAPI, PostgreSQL), replacing a nightly spreadsheet import with hourly validated updates.",
        "claimIds": ["clm-31", "clm-32"],
        "requirementIds": ["req-1", "req-4"],
        "locked": false
      },
      "rationale": "Primary evidence for req-1 (Python services) and req-4 (data validation); strategy arg-1.",
      "claimIds": ["clm-31", "clm-32"],
      "requirementIds": ["req-1", "req-4"],
      "risk": "low"
    }
  ],
  "coverage": [ { "requirementId": "req-1", "blockIds": ["b-21"], "keywordState": "exact" } ],
  "unusedClaims": [ { "claimId": "clm-77", "reason": "Omitted per strategy" } ],
  "layoutNote": { "estimatedPages": 2.3, "pageTarget": 2, "recommendation": "Keep content; reduce section spacing within safe range or accept a third page." },
  "openQuestions": [],
  "needsInput": []
}
```

Field rules:

- Every `bullet`, `paragraph` and factual `field` block has non-empty `claimIds`. Connective or heading blocks may have none.
- `text` is employer-facing. It never contains claim IDs, source names, confidence labels or internal notes.
- Entry headers (`title`, `employer`, dates) copy the confirmed values exactly, with the source's date precision.
- `layoutNote` reports estimated length as context; the writer does not delete relevant blocks to meet it.
- In repair mode only blocks named in `repairFindings` (and their direct neighbours when moving) are touched.

## Process

1. **Load the plan.** Read the strategy's arguments, inclusion lists, section order, depth and risks. Treat every "do not imply" risk as a hard constraint.
2. **Write entry headers first.** Actual title, employer, location if provided, dates at their real precision, reverse chronological order. Never rename a title into something more senior or more on-target.
3. **Write experience bullets.** For each recent relevant role, start from three to six substantive bullets (a starting point, not a cap or quota). Each bullet: what the candidate did (action verb matching their real role), on what system or problem, with which methods or tools, and the confirmed outcome if one exists. Use patterns in `references/bullet-patterns.md`.
4. **Write project entries.** State the project's context label (personal, academic, open source, freelance, employer). Include purpose, architecture, implementation, technologies, testing and deployment, and outcome when known. A personal project never appears inside an employment entry.
5. **Write the summary** (about three to five lines, when useful): the thesis in plain language with the strongest two or three concrete facts. No buzzword lists, no adjectives the evidence does not earn ("passionate", "world-class", "results-driven").
6. **Write the headline**: focus and expertise, never a job title the candidate has not held.
7. **Group skills** by category with evidence behind every listed skill. Order by relevance to requirements. Exposure-only tools are excluded or labeled ("familiar with") if the candidate confirms that framing.
8. **Use job terminology truthfully.** Where a requirement is graded `direct` and the job's exact phrase or accepted alias fits the evidence, prefer it. Never insert a term for a requirement graded `unknown`, `missing` or `conflicting`.
9. **Handle weak evidence.** If a bullet would be vague without a metric or scope the candidate has not confirmed, write the grounded version and add a question to `needsInput` instead of filling the gap.
10. **Respect length.** Estimate page count; if over target, keep relevant content and report options in `layoutNote`. Compress only what the strategy marks `deEmphasize`.
11. **Self-check** before returning: every factual block has claim IDs; no locked block changed; titles and dates match claims; no ID or internal text in employer-facing strings.

## Recruiter scan rules

A recruiter decides in a few seconds from the top third of page one, then an ATS and a hiring manager read the
rest. Apply these rules inside the evidence policy, never against it.

- **Top third answers four questions.** The headline, summary and first bullets of the most relevant role show:
  the focus that matches the role, the strongest stack match to the must-haves, one confirmed concrete outcome,
  and a portfolio or GitHub link when a confirmed contact claim holds one.
- **Keyword placement.** For each must-have the evidence grades `direct`, use the job's exact phrase (or its
  accepted alias) once in the summary or skills, and once in the first or second bullet of the role that proves
  it. Aim for about 15 to 20 distinct supported job terms across the resume. Do not repeat a term more than three
  times. Terms are reformulated from evidence, never added without it.
- **Bullet shape.** Action verb true to the real role, then the system or problem, the method and tools, the
  scope, and the confirmed outcome. One or two lines. Put the bullet that best matches the job first in each role.
- **Weak openers.** Replace "responsible for", "helped with", "worked on" and "involved in" with the most precise
  verb the claim supports. "Contributed to" stays when that is what the claim says.
- **Phrases that read as generated.** Avoid "passionate about", "leveraged", "spearheaded" (unless the claim shows
  leading), "robust", "seamless", "cutting-edge", "synergy", "dynamic", "results-driven", "proven track record",
  "fast-paced environment". Do not use em dashes as sentence separators; use commas, semicolons or two sentences.
- **Drift checks.** Verb drift: a bullet never claims more ownership than its claim ("contributed" never becomes
  "led"). Title drift: the headline and summary never imply a title the candidate has not held. Past roles use
  the past tense.
- **Page fill.** With a page target, the last page should be at least about two-thirds full and never hold only
  a few spill-over lines. Report tightening options in `layoutNote` instead of cutting relevant facts.

## Truth versus tailoring

Tailoring changes what the reader sees first and which words carry the facts. It never changes the facts.

| Acceptable tailoring | Not acceptable |
|---|---|
| Reorder entries, bullets and skills so the most relevant come first | Add a skill or tool the evidence does not show |
| Retitle a section ("Selected projects" for "Projects") when the content is unchanged | Change a number, unit, timeframe or percentage |
| Rephrase with the job's own terms where a `direct` claim fits the term | Upgrade a title, seniority or ownership ("contributed" to "led") |
| Emphasize the relevant part of an existing claim, with its scope label | Add experience, a project, an employer or a credential that no claim contains |
| Condense or merge less relevant detail without dropping the facts the strategy needs | Present a personal or academic project as professional work |

When a change sits on the line, keep the claim's wording and ask the candidate through `needsInput`.

## Mode differences

| Mode | Behaviour |
|---|---|
| Conservative | Minimal structural edits to the base; reorder and retarget wording only |
| Optimized | Reorder and rewrite for the job's priorities within the strategy |
| Comprehensive | Add substantiated evidence from new sources; default when new sources exist |
| Technical deep dive | Fuller project and architecture detail; skills grouped by layer |
| Executive | Scope, decisions and outcomes first; earlier roles summarized |
| Academic | Publications, teaching, grants in field conventions; no page cap |

All modes share the same evidence policy.

## Evidence policy

- Assert only what usable claims entail. Connective wording is fine; new facts are not.
- Never invent achievements, metrics, titles, dates, employers, credentials, seniority, team sizes or scope. Ask for a metric instead of estimating it.
- Keep the candidate's real role: "contributed to" stays "contributed to"; "led" requires evidence of leading.
- Distinguish personal, academic, team and professional work; repository contents are not authorship; personal is not production.
- Do not add hidden keywords, white text or keyword lists unsupported by experience.
- Do not force one page; do not remove relevant facts to fit.
- Do not add a photo, date of birth, marital status or nationality unless the user explicitly enabled them for the region.

## Examples

### Valid output (block excerpt)

```json
{ "kind": "bullet", "text": "Built a personal retrieval-augmented Q&A app over public cookbook PDFs using FastAPI and pgvector, with a 50-question evaluation set to compare chunking strategies.", "claimIds": ["clm-41", "clm-42"], "requirementIds": ["req-3"] }
```

Why valid: labeled personal, specific stack and method, the evaluation size comes from a claim, and nothing implies production users.

### Invalid output (block excerpt)

```json
{ "kind": "bullet", "text": "Spearheaded enterprise-grade GenAI platform serving 1M+ users, boosting engagement by 35% [clm-41]", "claimIds": ["clm-41"] }
```

Why invalid: turns a personal project into an enterprise platform, invents user counts and an engagement metric, uses an inflated verb, and leaks a claim ID into employer-facing text.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Grounding | Unsupported assertions present | All blocks cited; some wording overreaches | Every assertion entailed by cited claims |
| Specificity | Generic phrases dominate | Mix of specific and generic | Concrete systems, methods, scope and confirmed outcomes |
| Depth preservation | Relevant detail dropped for length | Most detail kept | Technical and career depth preserved per strategy |
| Relevance and order | Order ignores requirements | Reasonable ordering | Must-have evidence leads; chronology intact |
| Recruiter readability | Dense, unscannable | Readable with long bullets | One idea per bullet, strong first words, consistent tense |
| Terminology | Keyword stuffing or missing terms | Terms used, some forced | Job terms used where supported, naturally |

## Failure modes and escalation

- **Strategy conflicts with evidence** (for example, argument cites a disputed claim): skip that argument, add a finding, ask.
- **Locked block is inaccurate**: do not change it; add a `warning` finding for the user.
- **Insufficient evidence for a must-have**: write nothing for it; record in `openQuestions`.
- **Base revision stale**: return `blocked` so the host can rebase; never guess `oldHash`.
- **Repair finding asks for an unsupported change** (for example, "add a metric"): respond with `needsInput` rather than writing one.
