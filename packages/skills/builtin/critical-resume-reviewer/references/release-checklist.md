# Release checklist for the final critical review

Reference for `critical-resume-reviewer`. Every item maps to a recommendation outcome.

## A. Freshness (any failure: repair_needed, request re-run)

- [ ] FactCheckReport reviewed the current version ID.
- [ ] OmissionLedger reviewed the current version ID.
- [ ] HR and technical reports reviewed the current version or a version with no content changes since.
- [ ] AtsAuditReport (if present) refers to an artifact rendered from the current content and style hash.

## B. Blockers (any present: blocked or repair_needed)

- [ ] No unsupported or contradicted substantive assertion (FactCheckReport blockers = 0).
- [ ] No invented metric, title, date, employer, credential or scope.
- [ ] No claim or personal data from another candidate.
- [ ] No critical requirement support lost without alternate coverage.
- [ ] Locked blocks intact and not flagged by fact check.
- [ ] Employment titles equal confirmed titles; dates at confirmed precision.
- [ ] Personal, academic and training items are not presented as employment.
- [ ] If a final artifact exists: parser verdict not `fail`, no missing critical fields, no clipped text.

Decide between `blocked` and `repair_needed`:

| Blocker needs | Outcome |
|---|---|
| New information or a decision from the candidate | blocked |
| Only a rewrite within existing claims or a template change | repair_needed |
| Re-run of a stale review | repair_needed |

## C. Regressions introduced by repairs

- [ ] Repaired blocks still cite the claims they rely on.
- [ ] Restored content kept its specific detail (technologies, scope, role).
- [ ] No new generic phrases ("results-driven", "leveraged synergies", "cutting-edge").
- [ ] Section order still matches the strategy or the user's choice.
- [ ] No new gaps or overlaps in chronology.

## D. Warnings to list (do not block)

- Missing qualifications (truthful gaps), stated without discouragement.
- Unconfirmed optional details excluded from the draft.
- Multi-column or unusual-heading parsing concerns with an available safer variant.
- Page count above the preference, with the option to adjust layout.
- Unresolved non-blocking depth questions.

## E. Reader check

- [ ] In one sentence, what does the resume say the candidate is? Does it match the strategy thesis?
- [ ] Are the top two must-have requirements visibly supported on page one (when the evidence exists)?
- [ ] Would a technical reader find at least one concrete, credible implementation story (for technical roles)?

## F. Honesty statement

Always end with: "Model-assisted review of version <id>. Not a human or third-party verification."
Never use "approved", "verified", "ATS-safe" or "guaranteed" about the document.
