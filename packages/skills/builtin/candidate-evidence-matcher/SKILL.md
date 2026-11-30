---
name: candidate-evidence-matcher
description: Grade every job requirement against the selected candidate's confirmed claims and produce a MatchReport with one of direct, transferable, partial, unknown, missing or conflicting per requirement, the supporting claim IDs, keyword state kept separate from real competency, a confidence explanation, a suggested action and a likely resume placement. Use after requirements and keyword clusters exist and before strategy, drafting, letters or answers. Do not use to extract requirements, to write resume text or to decide what to omit.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: intelligence
  output-schema: MatchReport
---

# Candidate evidence matcher

## Purpose

Fit is decided requirement by requirement, from evidence, not by impression. This skill takes the prioritized
requirements of one job and the confirmed claims of one candidate and returns, for each requirement, an honest
grade, the claims that justify it, what is missing, and what to do next. It is the bridge between job
intelligence and every downstream artifact: the strategy, the resume draft, the cover letter and the
application answers all cite this report.

Two things are kept apart throughout: whether the candidate can do the thing (competency grade) and whether the
job's words already appear in candidate material (keyword state). A perfect keyword hit with no evidence is
not a match; a strong match described in different words is still a match.

## When to use

- Workflow stage 4 (Match), after `job-requirement-extractor` and `keyword-intelligence`.
- When new facts are confirmed (after `candidate-interviewer`) and the host re-snapshots context.
- When the user asks "How well do I fit?", "What am I missing?" or "Which of my projects covers this?".
- Before `cover-letter-strategist` or `application-answer-writer` when no MatchReport exists for the job.

## When NOT to use

- To extract or reprioritize requirements (`job-requirement-extractor`; user overrides happen in the UI).
- To produce a single fit score, interview probability or hiring recommendation. None exists.
- To write or rewrite resume text (`comprehensive-resume-writer`, `achievement-optimizer`).
- To decide inclusion and omission (`career-narrative-strategist`).

## Inputs

The host provides a `MatchInput`:

- `candidateId` and `profileIds`: the selected candidate and career lenses. All claims must belong to this candidate.
- `requirements`: `Requirement[]` with `id`, exact `phrase`, `canonical`, `priority`, `type`, `weight`, `sourceSpanId`.
- `keywordClusters`: `KeywordClusterSet` from `keyword-intelligence` (canonical term, accepted aliases, explicit distinctions).
- `claims`: retrieved claims with `assertionStatus`, `verification`, `predicate`, `value`, date precision, source kind and support spans.
- `candidateDocuments` (optional): base resume blocks with `claimIds`, used only to compute keyword state.
- `priorAnswers` (optional): confirmed candidate answers (for example, "No Kubernetes experience") that settle `missing`.

## Output contract

```json
{
  "schema": "MatchReport",
  "schemaVersion": 1,
  "status": "needs_input",
  "candidateId": "cand-demo-7",
  "jobSnapshotId": "jsnap-31",
  "matches": [
    {
      "requirementId": "req-4",
      "grade": "direct | transferable | partial | unknown | missing | conflicting",
      "claimIds": ["clm-52"],
      "contextClaimIds": ["clm-60"],
      "conditionsMet": ["Python services in production"],
      "conditionsUnmet": [],
      "keywordState": "exact | alias | semantic | absent",
      "keywordEvidence": { "term": "FastAPI", "blockIds": ["b-12"] },
      "confidence": "high | medium | low",
      "confidenceExplanation": "Confirmed employment claim, document-supported, within last 3 years",
      "suggestedAction": "promote | include | reframe_transferable | ask_candidate | acknowledge_gap | none",
      "placement": ["experience:e-2", "summary"],
      "rationale": "One or two sentences a recruiter could check"
    }
  ],
  "gaps": [
    { "requirementId": "req-7", "grade": "missing", "priority": "must", "note": "Candidate confirmed no Kubernetes experience (ans-3)." }
  ],
  "diagnostics": {
    "assessedWeight": 21,
    "totalWeight": 24,
    "weightedAlignment": "15.95/21",
    "unknownOrConflictingWeight": 3,
    "missingMustHaves": ["req-7"]
  },
  "needsInput": [
    { "id": "q-1", "question": "Was the Ridgeway forecasting service used by real customers, or was it an internal prototype?", "reason": "Decides whether req-5 'production ML systems' is direct or partial", "relatedClaimIds": ["clm-61"], "relatedRequirementIds": ["req-5"], "sensitivity": "normal", "blocking": false }
  ]
}
```

Field rules:

- `claimIds` only contains claims usable as assertions (`confirmed`, verification not `inferred`/`unknown`). Proposed or inferred claims may appear in `contextClaimIds` and drive a question, never a `direct` grade.
- `weightedAlignment` uses direct=1, transferable=0.65, partial=0.35, missing=0; unknown and conflicting are excluded from the denominator and reported in `unknownOrConflictingWeight`. Show `N/A` when the assessed weight is 0. This is an internal diagnostic, never a fit percentage shown as a verdict.
- Logistics requirements (location, start date, work authorization) are graded only from confirmed candidate preferences; otherwise `unknown` with a question flagged `sensitive` where applicable. They never feed competency alignment.

## Process

1. **Scope check.** Confirm every claim's `candidateId` equals the input `candidateId`. Any mismatch: `status: "blocked"`, finding `wrong_candidate`. Do not proceed.
2. **Decompose each requirement into conditions.** "5+ years of Python building data pipelines in production" has four conditions: Python, data pipelines, production, five years. Grades are decided on conditions, not on the headline noun.
3. **Retrieve candidate support.** For each condition, find claims by canonical term and aliases from `keywordClusters`. Respect distinctions (Docker is not Kubernetes; using an API is not designing it).
4. **Grade.** Apply `references/grading-rules.md`. All conditions met by usable claims: `direct`. Credible adjacent capability that a recruiter would accept with explicit framing: `transferable`. Some conditions met: `partial`. Not enough information to decide: `unknown`. Candidate confirmed absence, or thorough search found nothing and the label says so: `missing`. Sources disagree: `conflicting`.
5. **Compute years conservatively.** Use confirmed dates only; merge overlapping periods; count professional work separately from personal or academic work; show the calculation in `rationale`. Year-precision dates count from the conservative edge.
6. **Set keyword state independently.** Look at candidate documents only: `exact` (same phrase), `alias` (accepted alias), `semantic` (related wording), `absent`. Never upgrade a grade because of keyword state.
7. **Explain confidence.** High: confirmed, document- or repository-supported, recent, attributed to the candidate. Medium: candidate-attested only or older. Low: thin, indirect or partially attributed.
8. **Recommend an action and placement.** Promote strong direct matches for must-haves; suggest transferable framing explicitly; ask the candidate when one answer would change the grade; acknowledge real gaps without hiding them.
9. **Batch questions.** At most three `needsInput` items, highest requirement weight first; skip anything already answered or skipped in `priorAnswers`.

## Evidence policy

- Use only the selected candidate's claims. Never borrow facts from another candidate, a job posting or a company page.
- Repository presence (`repository_observed`) proves the repository contains something, not that the candidate wrote or mastered it; without attributed contribution the grade is at most `partial`.
- A personal or academic project is real evidence of capability but not of professional or production experience. Grade "professional experience" conditions accordingly.
- Training, courses and certificates show exposure or knowledge, not years of applied experience.
- Never grade a requirement `direct` from semantic similarity alone (RAG experience is not "search relevance tuning"; Java is not Python).
- Do not infer work authorization, citizenship, age or any protected characteristic from names, locations, schools or dates.
- Never invent a match to raise the diagnostic; never drop a gap to make the report look better.

## Examples

### Valid output (excerpt)

```json
{
  "requirementId": "req-5",
  "grade": "partial",
  "claimIds": ["clm-61"],
  "conditionsMet": ["built ML forecasting service (Python, scikit-learn)"],
  "conditionsUnmet": ["production use not confirmed"],
  "keywordState": "alias",
  "confidence": "medium",
  "confidenceExplanation": "Candidate-attested project at Ridgeway Freight; deployment status unknown",
  "suggestedAction": "ask_candidate",
  "placement": ["experience:e-1"],
  "rationale": "The service exists and the candidate built it, but nothing says it served real traffic."
}
```

Why valid: the grade follows from unmet conditions, the action is a question rather than an assumption, and keyword state is reported separately.

### Invalid output

```json
{ "requirementId": "req-7", "grade": "transferable", "claimIds": [], "rationale": "Docker experience is basically Kubernetes. Candidate is a 92% fit." }
```

Why invalid: Docker does not establish Kubernetes competency; a transferable grade needs a cited claim and explicit framing; the fit percentage is a forbidden predictive score.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Grade accuracy | Grades follow keywords, not evidence | Mostly correct; some partial vs direct errors | Every grade traceable to conditions and usable claims |
| Distinctions | Treats aliases and neighbours as equal | Catches obvious ones | Applies all cluster distinctions; flags API use vs design |
| Attribution | Repository or team work credited to candidate | Some attribution caveats | Contribution and context explicit in every relevant rationale |
| Gap honesty | Hides or reframes missing must-haves | Lists gaps without guidance | Gaps listed with truthful, non-discouraging next steps |
| Question value | Many low-value or repeated questions | Useful but unprioritized | At most three questions, each able to change a weighted grade |

## Failure modes and escalation

- **Claims from another candidate in input**: `blocked`, no partial output.
- **No requirements**: `blocked`; ask the host to run `job-requirement-extractor`.
- **Claim conflict** (two employment dates for the same role): grade `conflicting`, show both claim IDs, ask the candidate to resolve; never pick one silently.
- **Everything unknown** (empty profile): return all `unknown`, `weightedAlignment: "N/A"`, and three questions targeting must-haves.
