# Technical credibility signals

Reference for `senior-technical-recruiter`.

## Strong signals (when supported by claims)

| Signal | Example of grounded phrasing |
|---|---|
| Named system and boundary | "the shipment-events consumer service", "the nightly ledger reconciliation job" |
| Concrete design decision | "chose idempotent upserts keyed by event ID to tolerate redelivery" |
| Interface or data flow | "exposed a gRPC API consumed by the billing and support tools" |
| Verification practice | "added contract tests run in CI on every pull request" |
| Operation | "on-call for the service; wrote the runbook and alert thresholds" |
| Confirmed outcome | "reduced failed nightly runs from several per week to none over the following quarter" (only if confirmed) |
| Explicit contribution | "implemented the retry and dead-letter handling; teammates owned the producer side" |

## Weak or risky signals

| Pattern | Why it is weak | Better approach |
|---|---|---|
| "Leveraged AI/ML to drive innovation" | No system, action or method | State the model use, data, interface and evaluation from claims |
| "Expert in 25 technologies" | Breadth without evidence | Group skills; list only those with real use |
| "Built a scalable platform" | Scale and platform unverified | Name the component; add scale only if confirmed |
| "Production-ready" on a personal repo | Production implies real users and operations | "Personal project; deployed to a hobby VPS" if true |
| "Full-stack" with only frontend evidence | Scope overstatement | Describe actual layers worked on |
| Listing a repository's dependencies | Repository contents are not skill | Cite the candidate's own code using the dependency |

## Context labels

| Context | Required evidence | Label in document |
|---|---|---|
| Professional | Employment claim with employer and dates | Experience entry |
| Freelance/contract | Client or contract claim | Experience entry marked Freelance/Contract |
| Open source contribution | Merged contributions attributed to candidate | Projects or Open Source, naming the project and contribution |
| Personal project | Candidate attestation or own repository | Projects, labeled personal |
| Academic | Course, thesis or degree claim | Education or Projects labeled academic |
| Training | Course or bootcamp claim | Education/Training, never Experience |

## Technology distinctions (do not treat as equivalent)

- Docker ≠ Kubernetes; docker-compose ≠ orchestration at scale.
- Calling a hosted LLM API ≠ training or fine-tuning models.
- RAG prototype ≠ production search system.
- SQL querying ≠ database administration or schema design.
- Using AWS console ≠ designing cloud architecture or infrastructure as code.
- Python ≠ Java; React ≠ React Native; Spark ≠ pandas.
- Unit tests written by the candidate ≠ "owned QA strategy".
- Reading a codebase ≠ maintaining it.

## Repository evidence interpretation

| Observation | Supports | Does not support |
|---|---|---|
| Dependency in manifest | Repository uses the library | Candidate expertise |
| Test files present | Repository has tests | Candidate wrote them, unless attributed |
| CI config present | Repository has CI | Deployment to production |
| Dockerfile / k8s manifests | Packaging/deployment intent | Live deployment, scale, uptime |
| README describing users or scale | Author's description | Independent verification |
| Commits authored by candidate's verified identity | Candidate contributed those changes | Ownership of the whole project |
| Fork of another project | Candidate has a copy | Original authorship |

## Depth questions that work

- "Which parts of this service did you design or implement yourself, and which did teammates own?"
- "Was it deployed somewhere other people used it? Who were the users?"
- "How did you test it? Unit, integration, contract, manual?"
- "Did anything measurably change afterwards? If so, what was measured, over what period, and who measured it?"
