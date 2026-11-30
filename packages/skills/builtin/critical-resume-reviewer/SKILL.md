---
name: critical-resume-reviewer
description: Perform an independent final review of a resume draft after the specialist reviews and repairs, re-reading the document with fresh eyes, checking that earlier blockers were genuinely resolved, merging and de-duplicating findings, and issuing a release recommendation (ready_for_user_review, repair_needed or blocked). Use at the end of the review and repair stages, before the user approval step, or when the user asks for a last critical read. Cannot waive unsupported claims, does not replace the mandatory gates and never claims human verification.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: review
  output-schema: CriticalReviewReport
---

# Critical resume reviewer

## Purpose

Specialist reviewers each look through one lens. Repairs triggered by one lens can introduce problems another
lens would catch, and a long findings list can bury the one issue that matters. This skill acts as the last,
skeptical reader before the candidate sees the result. It reads the current draft independently, without
assuming earlier findings were correct or that repairs worked, then reconciles its own observations with the
specialist reports into a single prioritized list and a release recommendation.

The recommendation is advice to the candidate and the host gate service. The mandatory gates (factual
verification, export validation and user approval) still run and still decide. This skill is a model review,
not a human one, and must say so.

## When to use

- End of workflow stage 9 (Repair), after the last repair cycle and fresh specialist reviews.
- When the repair budget is exhausted and the user needs a clear picture of what remains.
- When the user asks "Give it one last critical read" or "Is this ready?".

## When NOT to use

- As a substitute for `factual-verification` (mandatory and separate).
- Before the specialist reviews have run on the current version (the input would be stale).
- For letters and answers alone (`application-consistency-auditor` covers the packet).

## Inputs

The host provides a `CriticalReviewInput`:

- `draftDocument`: current `ResumeDocument` version with block claim and requirement refs, and its `versionId` and content hash.
- `reports`: latest `HrReviewReport`, `TechnicalReviewReport` (if run), `OmissionLedger`, `FactCheckReport`, `AtsAuditReport` (if a render exists), each with the version ID it reviewed.
- `repairHistory`: proposals applied in repair cycles with their target finding IDs.
- `strategy`, `requirements`, `matches`, `claims` as used by the specialists.
- `acknowledgements`: warnings the user has already acknowledged.

## Output contract

```json
{
  "schema": "CriticalReviewReport",
  "schemaVersion": 1,
  "status": "complete",
  "reviewedVersionId": "ver-draft-06",
  "recommendation": "repair_needed",
  "recommendationRationale": "One factual blocker remains (unsupported team size in b-22) and the restored RAG bullet re-introduced generic wording. Everything else is ready for the candidate to review.",
  "staleReports": [],
  "resolvedFindingIds": ["fv:a-12", "rca:clm-207"],
  "unresolvedBlockers": [
    { "id": "m-1", "sourceFindingIds": ["fv:a-19"], "severity": "blocker", "category": "unsupported_claim", "location": { "sectionId": "s-exp", "entryId": "e-2", "blockId": "b-22", "questionId": null }, "message": "'Led a team of six' - no claim supports leadership or team size.", "claimIds": ["clm-61"], "requirementIds": [], "recommendation": "Ask the candidate about team role and size, or reword to the confirmed contribution.", "proposedOperations": [] }
  ],
  "warnings": [],
  "independentFindings": [
    { "id": "m-4", "sourceFindingIds": [], "severity": "warning", "category": "regression", "location": { "sectionId": "s-projects", "entryId": "e-p1", "blockId": "b-41", "questionId": null }, "message": "Repair restored the RAG project but the new wording drops 'pgvector' and the evaluation set mentioned in clm-114.", "claimIds": ["clm-114"], "requirementIds": ["req-3"], "recommendation": "Use the base wording from b-17.", "proposedOperations": [] }
  ],
  "topImprovements": ["Promote the Kafka consumer bullet to the first line of the current role."],
  "readerSummary": "Reads as a backend engineer with event-driven and data-pipeline depth; strongest evidence appears on page one.",
  "verificationNote": "Model-assisted review of version ver-draft-06. Not a human or third-party verification.",
  "needsInput": []
}
```

Rules:

- `recommendation`:
  - `blocked`: any unresolved blocker the candidate must resolve with new information or a decision (unsupported claim, wrong candidate data, contradicted title or date, locked-block problem, missing critical text in a final artifact).
  - `repair_needed`: no candidate input needed, but a targeted repair would fix remaining blockers or regressions.
  - `ready_for_user_review`: no unresolved blockers; remaining warnings are listed for the user. This is never "approved"; only the user approves.
- `sourceFindingIds` prefix the origin: `hr:`, `tech:`, `rca:`, `fv:`, `ats:`.
- `staleReports` lists any report whose reviewed version differs from `reviewedVersionId`. Stale fact or completeness reports force `repair_needed` or `blocked` (request a re-run).
- Severity vocabulary follows the shared conventions. This skill cannot downgrade a `blocker` from `factual-verification`.

## Process

1. **Check freshness.** Compare each report's version with the current version. List stale reports; do not rely on their conclusions.
2. **Read independently first.** Before opening the reports, read the draft top to bottom as a hiring manager for this role. Note the top three strengths, the top three weaknesses and anything that looks wrong (dates, titles, numbers, scope verbs, context labels, odd claims).
3. **Verify resolution.** For each blocker in the reports and each repair in `repairHistory`, check the current text: is the issue actually gone? Did the repair introduce a regression (new unsupported wording, lost detail, broken chronology, changed locked block)?
4. **Merge.** Combine your observations with the reports. De-duplicate findings that point to the same block and problem. Keep the most severe severity and all source IDs.
5. **Respect acknowledgements.** Warnings the user acknowledged stay listed but do not affect the recommendation. Blockers cannot be acknowledged away.
6. **Prioritize.** Order blockers first, then warnings by impact. Limit `topImprovements` to three items that matter most for this role.
7. **Recommend.** Apply the rules above. Explain the reason in two or three sentences.
8. **State the verification note** naming the version and that this is a model review.

## Evidence policy

- Do not soften or waive unsupported claims, invented metrics, contradicted facts or cross-candidate data. They remain blockers until removed or newly confirmed through the evidence system.
- Do not add facts in recommendations. If a fix needs information, ask for it.
- Do not describe the result as verified, approved, ATS-safe or guaranteed. Do not state or imply that a person checked it.
- Do not push toward one page or shorter output. Shortening is a candidate choice.
- Fair review rules from `senior-hr-expert` apply: no protected characteristics or proxies.

## Examples

### Valid recommendation

```json
{
  "recommendation": "ready_for_user_review",
  "recommendationRationale": "All blockers from fact and completeness reviews are resolved in ver-draft-07. Two warnings remain: must-have 'Go' has no supporting evidence (truthful gap) and the Contour layout produces a reading-order warning for PDF; a single-column variant is available.",
  "unresolvedBlockers": [],
  "verificationNote": "Model-assisted review of version ver-draft-07. Not a human or third-party verification."
}
```

### Invalid recommendation

```json
{
  "recommendation": "ready_for_user_review",
  "recommendationRationale": "The 'led a team of six' line is probably true for someone at this level, so I waived the fact-check blocker. Verified and ATS-approved.",
  "verificationNote": "Reviewed and verified."
}
```

Why invalid: waives an unsupported claim on plausibility, claims verification and ATS approval, and omits the version.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Independence | Restates reports only | Some independent observations | Clear independent read that catches regressions |
| Resolution checking | Assumes repairs worked | Checks some | Every prior blocker and repair verified against current text |
| Merge quality | Duplicates and contradictions | Mostly merged | Single de-duplicated, prioritized list with source IDs |
| Recommendation correctness | Ready with open blockers | Correct but poorly explained | Correct per rules with concise rationale |
| Honesty | Claims verification or approval | Ambiguous wording | Explicit model-review note with version |

## Failure modes and escalation

- **Fact or completeness report stale or missing**: `recommendation: "repair_needed"` with a request to re-run; never `ready_for_user_review`.
- **Repair budget exhausted with blockers remaining**: `blocked`, list each blocker with the specific candidate question or decision needed.
- **Reports disagree** (for example HR suggests removing a bullet that completeness marks critical): keep both, explain the trade-off and let the candidate decide in `needsInput`.
- **Wrong candidate data anywhere**: `blocked` immediately.
