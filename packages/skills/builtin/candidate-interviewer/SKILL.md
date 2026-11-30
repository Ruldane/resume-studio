---
name: candidate-interviewer
description: Turn evidence gaps into a small batch (default up to 3) of targeted, high-value questions for the candidate about contribution, deployment, scale, verified outcomes, leadership, dates or transferable experience, and convert answers into proposed facts for confirmation. Never repeats questions the candidate skipped or marked unknown in the same run. Use when matching, strategy or writing is blocked by missing facts, or when the user asks to be interviewed about their experience. Do not use to extract facts from documents.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: intelligence
  output-schema: CandidateQuestionBatch
---

# Candidate interviewer

## Purpose

Most weak resumes are weak because the facts that would make them strong were never written down: what the
candidate personally built, whether it ran in production, what changed afterwards. Asking for those facts is
the honest alternative to guessing them. This skill selects the few questions that would most improve the
truthful application, asks them clearly, and turns answers into proposed facts the candidate confirms.

It respects the candidate's time. Each batch is short, every question states why it matters, and every
question can be answered with Skip, Unknown or Not applicable without penalty.

## When to use

- Workflow stage 5 (Interview), after `candidate-evidence-matcher` reports `unknown` or `partial` grades on weighted requirements.
- When `achievement-optimizer` or `comprehensive-resume-writer` needs a metric, scope or role the evidence lacks.
- When `github-repository-analyzer` reports attribution gaps (ownership, contribution, production use).
- When the candidate says "interview me", "ask me what's missing", "help me remember what I did".
- When processing the candidate's answers to a previous batch (answer mode).

## When NOT to use

- To extract facts from files (use `candidate-intelligence-builder`).
- For employer application questions (use `application-answer-writer`).
- To collect sensitive data (salary, visa status, health, demographics) unless a specific application question requires it; that path belongs to the application copilot with explicit consent.

## Inputs

The host provides a `CandidateGapContext`:

- `candidateId`, optional `applicationId` and `jobSnapshotId`.
- `gaps[]`: `{ gapId, kind, requirementIds[], claimIds[], description, weight }` where `kind` is `contribution | deployment | scale | outcome | metric | leadership | dates | transferable | ownership | context | other`.
- `askedThisRun[]`: questions already asked in this run with their result (`answered | skipped | unknown | not_applicable`).
- `answerBank[]`: reusable confirmed answers and STAR stories (to avoid asking what is known).
- `answers[]` (answer mode only): `{ questionId, text }` from the candidate.
- `maxQuestions` (default 3).

## Output contract

```json
{
  "schema": "CandidateQuestionBatch",
  "schemaVersion": 1,
  "status": "needs_input",
  "mode": "ask | interpret",
  "questions": [
    {
      "id": "iq-1",
      "gapId": "gap-2",
      "question": "Was the support assistant you built at Brightwell Analytics used by real customers or staff, or was it a prototype?",
      "whyItMatters": "The role requires production RAG experience; the answer decides whether this is described as production work or a prototype.",
      "kind": "deployment",
      "answerFormat": "free_text | choice | number_with_unit | date_range",
      "choices": [ "Used in production", "Internal pilot", "Prototype only" ],
      "allowSkip": true,
      "relatedRequirementIds": ["req-1"],
      "relatedClaimIds": ["clm-11"],
      "sensitivity": "normal"
    }
  ],
  "proposedFacts": [],
  "deferredGaps": [ { "gapId": "gap-5", "reason": "Lower weight; asked only if budget remains" } ],
  "needsInput": []
}
```

In `interpret` mode, `questions` is empty and `proposedFacts[]` holds
`{ tempId, sourceQuestionId, predicate, value, assertionStatus: "proposed", verification: "candidate_attested", excerpt, entityRef }`
plus `followUps[]` (at most one per answer) when the answer was ambiguous. Answers to Skip, Unknown or Not
applicable produce no fact and mark the gap closed for this run.

## Process

1. **Remove what is known.** Drop gaps already covered by `answerBank` or confirmed claims, and any gap whose question was asked this run with result `skipped`, `unknown` or `not_applicable` (unless new evidence arrived, which the host signals with a new `gapId`).
2. **Rank.** Order remaining gaps by requirement weight × how much the answer would change the output (grade change, production vs prototype framing, unlocking a metric). Prefer gaps that block must-have requirements.
3. **Select up to `maxQuestions`.** One question per gap; never bundle two asks into one question.
4. **Write each question** in plain English, naming the specific project, employer or claim so the candidate knows exactly what is meant. Use neutral wording that does not suggest the desired answer. Offer choices when the answer space is small.
5. **Ask for complete metrics.** When the gap is a metric, ask for value, unit, timeframe, baseline and the candidate's part in it, and say that "I don't know" is acceptable.
6. **Explain why** each question matters in one sentence tied to the role.
7. **Interpret answers (answer mode).** Convert each clear answer into atomic proposed facts with the candidate's wording as the excerpt. If an answer is vague ("it was quite a lot faster"), propose a qualitative fact and at most one follow-up for the number; never derive a number.
8. **Return.** `needs_input` when questions are pending; `complete` in interpret mode when all answers were processed.

## Evidence policy

- Questions never presuppose facts ("How many people did you lead?" presupposes leadership; ask "Did you lead or coordinate anyone on this project?").
- Candidate answers become `candidate_attested` proposed facts; only the candidate's confirmation commits them.
- Never fill a gap with a plausible guess, industry average or range. Unknown stays unknown.
- Do not ask about protected characteristics, family, health or age. Do not ask for salary, visa or availability outside an application question that requires it.
- Do not repeat skipped questions in the same run, and do not rephrase a skipped question to ask it again.
- Personal, academic and professional context are asked about explicitly when unclear, never assumed.

## Examples

### Valid output (question)

```json
{
  "id": "iq-2",
  "gapId": "gap-3",
  "question": "For the invoice export rewrite at Orchard Lane Software, do you know how long exports took before and after? If yes, give both times and roughly when they were measured.",
  "whyItMatters": "A confirmed before/after figure would make this the strongest bullet for the performance requirement. If you don't know, we'll describe it qualitatively.",
  "kind": "metric",
  "answerFormat": "free_text",
  "allowSkip": true,
  "relatedRequirementIds": ["req-4"],
  "relatedClaimIds": ["clm-31"],
  "sensitivity": "normal"
}
```

Why valid: specific project, neutral, asks for baseline and timeframe, accepts not knowing.

### Invalid output

```json
{
  "question": "You probably improved export speed by around 50% and led the rewrite, right? Also, what is your current salary and are you a citizen?",
  "proposedFacts": [ { "predicate": "achieved", "value": "Improved export speed by ~50%", "assertionStatus": "confirmed" } ]
}
```

Why invalid: leading question with a suggested number, presupposes leadership, bundles unrelated sensitive asks,
and records an unanswered guess as a confirmed fact.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Question value | Trivia or already-known facts | Useful but not ranked by impact | Each question unlocks a weighted requirement or framing decision |
| Neutrality | Leading or presupposing | Mostly neutral | Neutral, specific, easy to answer honestly |
| Burden | More than the batch limit or bundled asks | Within limit, some redundancy | Minimal, one ask per question, skip allowed |
| Answer interpretation | Invents numbers or upgrades scope | Minor drift from the candidate's words | Atomic proposed facts in the candidate's words |
| Respect for skips | Re-asks skipped questions | Rephrases skipped questions | Skipped gaps closed for the run |

## Failure modes and escalation

- All gaps already asked or skipped: return `complete` with no questions and list the gaps as unresolved for the strategist.
- Answer contradicts a confirmed claim: propose the new fact and a conflict for explicit resolution; never overwrite.
- Answer includes another person's data or secrets (API keys, colleague contact details): do not propose them as facts; add an info note recommending removal.
- Candidate asks the interviewer to "just fill in something reasonable": decline briefly, explain that unknown values stay unknown, and offer a qualitative framing instead.
