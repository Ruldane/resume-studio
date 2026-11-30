# Omission taxonomy and detection heuristics

Reference for `resume-completeness-auditor`. Load when classifying dispositions or proposing restorations.

## Dispositions

| Disposition | Definition | Typical signal |
|---|---|---|
| retained | Same claim, same specificity, same section | Claim ID present; named entities and role verb unchanged |
| rephrased | Same claim and specificity, different wording | Claim ID present; no entity, scope or outcome lost |
| moved | Same claim in a different section or entry order | Claim ID present under a different `sectionId` or position |
| condensed | Claim survives with less detail | Claim ID present; fewer named technologies, vaguer scope, weaker role verb, outcome removed |
| omitted | Claim no longer appears | Claim ID absent from all draft blocks |
| added | Claim not in base, present in draft | Draft claim ID absent from base; route to factual-verification |

## What counts as lost detail

Check these facets for every retained or condensed claim:

1. **Named technologies and methods**: languages, frameworks, datastores, protocols, algorithms, standards.
2. **Scope**: system boundaries, number of services, users or data volume (only if stated in the base or claim), team context.
3. **Candidate role**: designed, implemented, led, reviewed, contributed, maintained. A weaker or stronger verb than the evidence is a change.
4. **Outcome**: a confirmed result, qualitative or quantitative. Removing a confirmed metric is lost detail.
5. **Context**: employer, client domain, regulated environment, production vs personal vs academic.
6. **Time**: dates and precision. Dropping dates from an employment entry is lost detail and a chronology risk.

## Specificity loss patterns

| Base (grounded) | Draft (condensed) | Lost |
|---|---|---|
| Built a retrieval-augmented support assistant using FastAPI, pgvector and a 300-question offline evaluation set | Built AI solutions for support | FastAPI, pgvector, RAG method, evaluation practice |
| Migrated 14 batch jobs from cron to Airflow DAGs with retries and alerting | Improved data pipelines | Count, Airflow, reliability features |
| Wrote the incident runbook adopted by the payments on-call rotation | Contributed to documentation | Artifact, adoption by a named team |
| Designed the event schema for order lifecycle events (Avro, schema registry) | Worked with events | Design role, Avro, schema registry |

## Justification decision table

| Relevance | Strategy rationale present | Alternate coverage | Result |
|---|---|---|---|
| critical | any | none | blocking |
| critical | yes | yes | justified (cite alternate claim) |
| critical | no | yes | needs_review |
| relevant | yes | any | justified |
| relevant | no | any | needs_review |
| peripheral | any | any | justified (state why peripheral) |
| locked block | any | any | blocking if missing or changed |

Chronology rule: removing a role within the last ten years, or any role whose removal creates an unexplained
gap, is blocking unless the strategy explicitly replaces it with an accurate summary line (for example,
"Earlier roles (2009–2013): software developer positions in retail systems").

## Restoration preference order

1. Reinstate the base block verbatim (`insertBlock` with the base text and claim IDs).
2. Append the lost specifics to the condensed draft block (`replaceText` preserving the draft wording).
3. Move the entry or project to a more prominent position (`moveSection`).
4. Recommend layout changes (margins within safe range, spacing, an additional page) instead of deleting content.

Never restore by writing new facts. If the only way to restore coverage needs information not in the claims,
ask the candidate.
