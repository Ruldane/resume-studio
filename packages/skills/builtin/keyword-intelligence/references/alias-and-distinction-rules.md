# Alias and distinction rules

Reference for `keyword-intelligence`. An alias is a different name for the same thing. A related term is
something nearby. Only aliases count as keyword coverage; nothing in this file is evidence of competency.

## What qualifies as an alias

| Kind | Examples | Accept when |
|---|---|---|
| Acronym / expansion | RAG ↔ retrieval-augmented generation; CI/CD ↔ continuous integration and delivery; K8s ↔ Kubernetes; NLP ↔ natural language processing | Always, if the acronym is unambiguous in context |
| Spelling / punctuation | Node.js ↔ NodeJS ↔ Node; PostgreSQL ↔ Postgres; scikit-learn ↔ sklearn | Always |
| Vendor rename | Azure Active Directory ↔ Microsoft Entra ID | When the posting uses either name |
| Plural / form | microservice ↔ microservices; test automation ↔ automated testing | When meaning is unchanged |
| Version | Python 3 ↔ Python | Unless the posting stresses a specific version |

## Not aliases (record as related or distinct)

| Pair | Relation | Why not equivalent |
|---|---|---|
| Python ↔ Java | distinct | Different languages |
| Java ↔ JavaScript | distinct | Different languages; never substring-match |
| Docker ↔ Kubernetes | adjacent | Containers vs orchestration |
| Docker Compose ↔ Kubernetes | distinct | Local tool vs cluster orchestration |
| React ↔ React Native | adjacent | Web vs mobile targets |
| SQL ↔ NoSQL / MongoDB | distinct | Different data models |
| AWS ↔ Azure ↔ GCP | distinct | Different clouds; cloud concepts transfer, services do not |
| Terraform ↔ CloudFormation | adjacent | Both IaC; different tools |
| Fine-tuning ↔ RAG | distinct | Different LLM techniques |
| Vector database ↔ RAG | component_of | A RAG system may use one; one does not imply the other |
| Machine learning ↔ AI | broader | "AI" is too broad to cover a specific ML requirement |
| Data analysis ↔ data engineering | adjacent | Different responsibilities |
| Scrum ↔ Agile | narrower | Scrum is one Agile framework; "Agile" does not imply Scrum |
| Using an API ↔ designing an API | distinct (responsibility level) | Consumer vs designer |
| Tableau ↔ Power BI | adjacent | Same category, different tools |
| Kafka ↔ RabbitMQ | adjacent | Both messaging; different semantics |
| Project management ↔ product management | distinct | Different roles despite shared "PM" acronym |

## Ambiguous acronyms

Resolve from posting context, otherwise flag:

- PM: project manager / product manager / preventive maintenance.
- ML: machine learning / markup language (rare) / millilitre in lab roles.
- CRM: customer relationship management (software or practice).
- QA: quality assurance (testing) / quality assurance (manufacturing, regulated).
- SRE: site reliability engineering (role or practice).

## Categories

| Category | Examples | Coverage metric |
|---|---|---|
| hard_skill | Python, dbt, Kubernetes | Included |
| experience | "5+ years in fintech", "production ML" | Included (wording only) |
| credential | AWS Certified Solutions Architect, BSc Computer Science | Included |
| responsibility | "own on-call rotation", "mentor engineers" | Included |
| domain | payments, logistics, clinical trials | Included |
| logistics | Hamburg hybrid, German C1, right to work | Excluded from coverage; shown separately |

## Document-state matching

1. Tokenize on word boundaries; treat `.js`, `#`, `++` as part of terms (C#, C++, Node.js).
2. Exact: the source phrase or canonical term appears.
3. Alias: an accepted alias appears.
4. Semantic: only a related term appears. Report it; it does not count as coverage.
5. Absent: none of the above.

Never recommend hidden text, white text, keyword-only sections created purely for parsers, metadata stuffing or
repeating terms beyond natural use. Supported terms belong in real sentences describing real work.
