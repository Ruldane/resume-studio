# Attribution and evidence signals

Reference for `github-repository-analyzer`. What each signal does and does not show.

## Signal table

| Signal | Shows | Does not show |
|---|---|---|
| Repository under candidate's personal account | Candidate controls the repository | That they wrote it (forks, imports, templates) |
| `isFork: true` / parent repository | Derived from another project | Any original contribution unless commits show it |
| Authorized commit data: candidate authored most commits | Candidate likely wrote much of the code | Quality, scale or production use |
| Candidate commits limited to some paths | Contribution scope (for example `api/`, `docs/`) | Ownership of other paths |
| Dependency in manifest (`package.json`, `pyproject.toml`, `go.mod`, `pom.xml`) | The project uses it | Candidate expertise or depth |
| Test files and CI workflow | The project has automated tests/CI | Coverage level, unless a report is present |
| Dockerfile, Helm chart, Terraform, `fly.toml` | Deployment was configured | That it ran in production or for whom |
| README performance or user numbers | Someone wrote that claim | That it is true; ask the candidate |
| Stars and forks | Public interest | Production use, quality or authorship |
| Architecture docs (ADRs, diagrams) | Design was documented | Who made the decisions |
| License file | Licensing intent | Authorship |
| Course or bootcamp markers | Tutorial/template origin likely | Independent design |

## Origin heuristics

- **Tutorial/template likely**: README mentions a course, cohort or "follow along"; structure matches a starter template; commit history starts with a large single import; identical names to well-known sample apps. Mark `template_or_tutorial` and ask what the candidate changed or extended.
- **Contributed**: organization-owned repo with many authors; candidate commits a minority. Describe only the candidate's paths.
- **Original**: candidate created the repo and authored the majority of commits (authorized data). Still ask about team context if co-authors exist.

## Production signals ladder

1. `none` — no deployment configuration.
2. `configuration_only` — Dockerfile, CI deploy job, IaC files.
3. `stated_in_docs` — README or docs say it is live; treat as an unverified statement.
4. `candidate_confirmed` — candidate attested production use, users and context.

Only level 4 permits "production" wording in a resume, and only with the scope the candidate confirmed.

## Wording for proposed claims

| Observed | Acceptable proposed wording | Not acceptable |
|---|---|---|
| FastAPI + PostgreSQL in manifest, routes in `app/` | "Repository implements a FastAPI service backed by PostgreSQL" | "Expert in FastAPI and PostgreSQL" |
| `tests/` with pytest | "Includes a pytest suite for API routes" | "Achieved high test coverage" |
| Dockerfile + GitHub Actions deploy | "Containerized with a CI deployment workflow" | "Deployed to production" |
| README: "handles 10k req/s" | (gap) "README states 10k req/s; unverified" | "Scaled to 10k requests per second" |

## Secret handling

If a value looks like a credential (keys, tokens, connection strings with passwords), never copy it into
output. Report `{ path, lineStart }`, recommend the candidate rotate it, and exclude the span from evidence.
