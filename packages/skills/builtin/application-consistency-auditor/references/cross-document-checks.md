# Cross-document checks

Reference for `application-consistency-auditor`. Scope is always one candidate, one application, the selected
resume version, the current letter and the current answers.

## Fact keys and comparison rules

| Fact key | Normalize to | Consistent when | Typical conflict |
|---|---|---|---|
| `employment.<entity>.title` | Exact confirmed title | Same title (abbreviation differences allowed) | Letter says "Lead Engineer", resume says "Software Engineer II" |
| `employment.<entity>.dates` | Precision-aware range | Ranges equal at the coarser precision | Answer says "since 2018", resume shows 2019-06 |
| `experience.<skill>.years` | Months, professional vs personal | Recomputed value supports stated value | "5 years" vs 40 months computed |
| `project.<entity>.scope` | Context label + verbs | Same context (personal/academic/team/professional) and scope verbs | "personal project" vs "production system" |
| `metric.<claimId>` | Value + unit + timeframe | Identical or faithfully rounded down | Letter "40%", resume "35%" |
| `skill.<name>` | Presence + context | Skill claimed only where evidenced | Answer claims Kubernetes, resume and claims do not |
| `availability.start_date` | ISO date or "after notice" | Same date or same notice basis | Answer "immediately", letter "from March" |
| `availability.notice_period` | Duration | Same duration | "4 weeks" vs "2 months" |
| `salary.expectation` | Amount, currency, period, gross/net | Identical fields | Different currency or gross/net |
| `work_authorization.<aspect>` | Candidate's confirmed option | Same option everywhere and confirmed for this application | Unconfirmed or inferred |
| `relocation` | yes / no / conditional | Same stance | Letter "happy to relocate", answer "remote only" |
| `motivation.<topic>` | Candidate-confirmed statement | Traces to confirmation; no contradictions | Unconfirmed passion statements |

## Duration calculation

1. Take confirmed dated claims where the skill or role applies.
2. Convert to months at the stated precision. If only years are known, use whole years and mark the result approximate; do not assume months.
3. Merge overlapping intervals so concurrent roles are not double counted.
4. Separate professional (employment, freelance, contract) from personal, academic and training use.
5. Compare with the stated value. "Over N years" is acceptable if the computed months exceed N × 12. Rounding up is not acceptable.
6. Show the calculation in the finding.

## Sensitive facts

Require explicit candidate confirmation for this application (or a configured, unexpired reusable scope):

- salary or compensation expectation,
- start date, availability, notice period,
- work authorization, sponsorship, visa status, right to work,
- relocation and travel willingness,
- criminal record or background-check questions,
- demographic and voluntary self-identification (may be skipped; skipping is not a conflict).

Never infer from location, name, language, nationality, school or prior employers. Never select an option on the
candidate's behalf. Ask using the employer's exact question wording and options.

## Staleness

Mark an item stale when:

- the selected resume version changed after the letter or answer was drafted,
- the job snapshot changed,
- a claim the item cites was superseded or disputed,
- a sensitive confirmation expired.

Stale items are warnings, and they block the packet if they are required and their facts changed.

## Packet blocking summary

`packetBlocked = true` when any of:

- a material contradiction exists,
- a statement is unsupported by confirmed claims,
- a required question is not `ready` or `approved`,
- a required sensitive fact lacks explicit confirmation,
- a choice answer uses a value outside the allowed option IDs,
- content from another candidate or application appears.
