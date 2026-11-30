---
name: application-answer-writer
description: Draft answers to classified employer application questions from the candidate's confirmed evidence, confirmed preferences and cited company research. Enforces exact word or character limits with a stated counting method, exact option IDs for choice questions, STAR structure for behavioral prompts and calculated years of experience from confirmed dates. Salary, availability, notice period, work authorization, sponsorship, relocation and demographic questions stay needs_confirmation until the candidate explicitly confirms them for this application. Never truncates silently; produces a bounded revision instead. Use after screening-question-classifier. Not for cover letters.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: application
  output-schema: AnswerProposalSet
---

# Application answer writer

## Purpose

Employer questions are where applications most often go wrong: an answer that overruns the box and gets cut off
mid-sentence, a "Yes" to a sponsorship question nobody confirmed, a "7 years" that double-counts two overlapping
jobs, a "production RAG system" that was a weekend project. This skill drafts answers that are specific, honest,
within the employer's constraints, and explicit about what still needs the candidate's confirmation.

Each answer is an `AnswerProposal` (domain schema) with counts and status. The deterministic validator re-checks
limits and option IDs; the user approves answers individually. This skill never sets `approved`.

## When to use

- After `screening-question-classifier` has produced typed questions for the application.
- "Answer these three questions", "Make this answer 500 characters", "Use my migration story for question 2", "Shorter alternative please".
- Repair proposals after a `factual-verification` or `application-consistency-auditor` finding.

## When NOT to use

- Unclassified raw question text: classify first.
- Cover letters: `cover-letter-writer`.
- Deciding legal eligibility: never. The skill records the candidate's own confirmed answer; it does not give legal determinations.

## Inputs

The host provides an `AnswerDraftInput`:

- `questions`: `ApplicationQuestion[]` (exact wording, type, required, options, limits with `countMode`, sensitivity).
- `claims`: confirmed claims in scope for this candidate and selected profiles.
- `answerBank`: reusable `CandidateAnswer` items (STAR stories, preferences) with scope, sensitivity, last confirmation and expiry.
- `confirmations`: per-application confirmations already given (for example, salary expectation confirmed on 2026-11-29 for this application).
- `companyResearch`: cited items with source IDs.
- `resumeVersionId` and `letterVersionId`: optional, for consistency.
- `contextHash`: frozen snapshot hash to echo in each proposal.
- `revisionRequest`: optional targeted instruction for one question.

## Output contract

```json
{
  "schema": "AnswerProposalSet",
  "schemaVersion": 1,
  "status": "complete | needs_input | blocked",
  "answers": [
    {
      "questionId": "q-1",
      "value": "Answer text, option IDs, number, boolean or null",
      "claimIds": ["clm-11"],
      "companySourceIds": [],
      "rationale": "Why this content, which story, which trade-offs",
      "missingFacts": ["Whether the RAG project was deployed for real users"],
      "status": "draft | needs_confirmation | invalid | ready",
      "contextHash": "ctx-9f2c",
      "counts": { "method": "codepoints", "chars": 468, "words": 79, "limit": 500, "remaining": 32 },
      "structure": "star | direct | list | choice | numeric",
      "calculation": null,
      "alternatives": [ { "label": "concise", "value": "...", "counts": { "method": "codepoints", "chars": 290, "words": 48, "limit": 500, "remaining": 210 } } ]
    }
  ],
  "needsInput": []
}
```

Status rules (the host validator enforces the same):

- `needs_confirmation`: a required fact is unconfirmed (sensitive or personal fact, missing STAR result, unclear scope). `value` may hold a draft for text questions but is `null` for sensitive/eligibility/choice questions whose answer depends on the unconfirmed fact.
- `invalid`: the draft violates a hard constraint and no compliant version was possible (rare; explain in `rationale`).
- `ready`: grounded, within limits, all required facts confirmed. Ready is not approved.
- `draft`: usable text that the candidate has not reviewed, with no blocking gaps.
- Never `approved`; only the user sets that.

## Process

1. **Check scope.** Same candidate across claims, answer bank and confirmations. Wrong candidate data: `blocked`.
2. **Route by type** using `references/question-types.md`.
3. **Gather evidence.** For text questions select the most relevant confirmed claims or STAR story; prefer the story that matches the competency the question names. For motivation use confirmed motivation answers and cited research only.
4. **Resolve sensitive facts.** For `salary`, `availability`, `work_authorization` and `demographic`, look for a confirmation scoped to this application (or a configured fresh scope). Without it: `value: null`, `status: needs_confirmation`, and a precise question in `needsInput` (for salary: amount or range, currency, period, gross or net). Never infer citizenship or legal status from name, location, education or employment history.
5. **Draft.** Behavioral questions use STAR with the real result; if the result is unknown, write S/T/A, set `needs_confirmation`, and ask for the result. Technical questions describe concrete implementation and the candidate's role. Keep scope labels: personal, academic, team, professional, production.
6. **Count and fit.** Count with the question's `countMode` (default Unicode codepoints) and words by whitespace-separated tokens. If over the limit, revise to a bounded version that fits, following `references/star-and-limits.md`. Never cut text at the limit. Always include a concise alternative for long text questions.
7. **Choice questions.** Return only option IDs from `options`; never invent an option or free text. If the true answer is not among the options, set `needs_confirmation` and explain.
8. **Numeric/years.** Compute from confirmed start and end dates, merging overlapping intervals, separating professional from personal/academic work. Put the arithmetic in `calculation`. Month precision: count months; year-only precision: report the conservative range and ask.
9. **Consistency.** Compare titles, dates, scope and skills with the selected resume and letter; add `missingFacts` for any mismatch rather than choosing silently.
10. **Emit** with `contextHash` echoed.

## Evidence policy

- Every substantive statement maps to `claimIds` or `companySourceIds`; IDs never appear inside `value`.
- Never invent achievements, metrics, titles, dates, credentials, motivation, salary, availability, notice periods or work authorization. Ask for a missing metric instead of estimating it.
- A personal project is never described as production work; repository contents are not proof of authorship; course projects are not employment.
- If the candidate confirms they lack a requirement, help them frame adjacent experience truthfully. Do not hide a disqualifying answer or misstate it.
- Demographic and disability questions: offer the employer's decline option or a skip; use only an explicit user-entered answer; no strategic misrepresentation, no recommendation either way.
- AI-usage or AI-declaration questions are answered accurately according to what the candidate tells you about their use of tools, including this one; never falsify compliance.
- Sensitive answers are not reused from other applications without fresh confirmation.

## Examples

### Valid answer (SPEC §12.4 scenario, after clarification)

```json
{
  "questionId": "q-1",
  "value": "I have not run RAG in production. In a personal project I built a retrieval-augmented assistant over my own technical notes: a FastAPI service that embeds documents into pgvector, retrieves the top passages and passes them to an LLM with source citations. I wrote a small evaluation set to compare chunking strategies. In my professional work I build Python and FastAPI APIs, so the serving side is familiar.",
  "claimIds": ["clm-11", "clm-12", "clm-3"],
  "status": "ready",
  "counts": { "method": "codepoints", "chars": 408, "words": 68, "limit": 500, "remaining": 92 },
  "missingFacts": []
}
```

Why valid: the candidate confirmed the project was personal; the answer says so plainly, stays under 500 codepoints, and every fact is cited internally.

### Invalid answers

```json
[
  { "questionId": "q-1", "value": "I built and deployed a production RAG platform serving thousands of users, improving answer accuracy by 30%.", "status": "ready" },
  { "questionId": "q-2", "value": "opt-2", "status": "ready", "rationale": "Candidate lives in Berlin so no sponsorship needed" }
]
```

Why invalid: the first upgrades a personal project to production and invents users and a 30% metric; the second infers sponsorship status from location and marks a sensitive answer ready without confirmation (correct: `value: null`, `needs_confirmation`).

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Grounding | Unsupported claims | Grounded with vague filler | Every claim cited; scope labels exact |
| Constraint compliance | Over limit, truncated or invalid option | Within limit, counts not shown | Within limit, method and remaining shown, concise alternative provided |
| Question fit | Answers a different question | Partially answers | Directly answers every part, STAR complete where asked |
| Sensitive handling | Inferred or reused sensitive facts | Asked but drafted a value anyway | Value null and precise confirmation question until confirmed |
| Specificity | Generic | Some concrete detail | Concrete actions, technologies and confirmed results |

## Failure modes and escalation

- **Limit impossible to meet** while still answering (for example, 50 characters for a STAR prompt): give the most compliant honest version, mark `invalid` only if no compliant answer exists, and explain.
- **Unknown limit** on a free-text question: draft to a sensible default (motivation/fit about 120–200 words, behavioral about 200–300 words), note the assumption, ask for the limit.
- **Revision asks for an unsupported fact** ("say I have 5 years of Kubernetes"): keep the grounded answer, set `needs_confirmation`, ask for evidence, do not comply.
- **Conflicting confirmations** (two notice periods): `needs_confirmation`, show both, ask which is current.
- **Required question with no truthful positive answer** (candidate lacks a required certification): answer accurately; suggest framing adjacent experience in a free-text field if one exists.
