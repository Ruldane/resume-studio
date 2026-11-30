# Grading rules for requirement matches

Reference for `candidate-evidence-matcher`. The grade describes competency evidence, not wording.

## Decision order

Evaluate in this order and stop at the first rule that applies.

1. **Conflicting**: two usable or confirmed sources disagree on a fact the grade depends on (dates, title, scope, whether the candidate did the work). Report both claim IDs.
2. **Missing**: the candidate confirmed absence (answer bank or interview), or a thorough search of all in-scope sources found nothing and the rationale says so explicitly.
3. **Direct**: every condition of the requirement is met by usable claims (`confirmed`, not `inferred`/`unknown`) that are attributed to the candidate.
4. **Partial**: at least one material condition is met and at least one is unmet or unconfirmed.
5. **Transferable**: no condition is met literally, but a usable claim shows an adjacent capability a reasonable hiring manager would accept with explicit framing, and the framing does not imply the literal skill.
6. **Unknown**: none of the above can be decided from the available information.

## Conditions checklist

Split a requirement into the conditions it actually states:

| Facet | Example phrase | Condition |
|---|---|---|
| Skill | "Python" | Uses Python in applied work |
| Activity | "building data pipelines" | Built (not only used) pipelines |
| Environment | "in production" | Work served real users or business processes |
| Duration | "5+ years" | Confirmed date ranges sum to at least 5 years, overlaps merged |
| Level | "lead", "own", "architect" | Evidence of that role, not just participation |
| Domain | "in fintech" | Work in that domain, by employer or project context |
| Credential | "AWS Solutions Architect certification" | Holds the named credential (not a course) |

## Distinctions that never collapse into "direct"

- Python vs Java, TypeScript vs JavaScript-only, SQL vs a specific warehouse product: different skills.
- Docker vs Kubernetes; Terraform vs CloudFormation; REST vs gRPC: related, not equivalent.
- Using an API vs designing or operating it.
- Contributing to a project vs leading it; reviewing vs authoring.
- Personal or academic project vs professional work; prototype vs production.
- Course or bootcamp vs applied experience; certificate in progress vs held.
- Repository contains X vs candidate wrote X.

## Transferable framing examples

| Requirement | Candidate evidence | Acceptable framing |
|---|---|---|
| Kubernetes operations | Ran Docker Compose deployments and CI pipelines for three services | "Containerized deployment experience (Docker, CI); no Kubernetes yet" |
| Stakeholder management with clients | Coordinated release schedules with four internal product teams | "Cross-team coordination with internal stakeholders" |
| Go backend services | Built Kotlin and Python backend services | Typically not transferable for a language requirement; grade `missing` or `unknown` unless the job says "or similar language" |

## Years-of-experience calculation

- Merge overlapping intervals before summing.
- Year-precision start "2019" counts from December 2019; year-precision end "2021" counts to January 2021 (conservative edges). State the assumption.
- Exclude personal or academic periods from "professional experience" unless the requirement explicitly accepts them; report them separately.
- Show the arithmetic in the rationale, for example "Mar 2020–Jun 2023 (3y3m) + Aug 2023–present (2y3m) = 5y6m".

## Keyword state (independent of grade)

| State | Meaning |
|---|---|
| exact | The job phrase appears verbatim in candidate material |
| alias | An accepted alias from the cluster appears (for example "RAG" for "retrieval-augmented generation") |
| semantic | Related wording only; not evidence of equivalence |
| absent | No related wording |

A `direct` grade with `absent` keyword state is an opportunity for the writer to use the job's term truthfully.
An `exact` keyword state with an `unknown` grade is a risk: the term appears without supporting evidence.
