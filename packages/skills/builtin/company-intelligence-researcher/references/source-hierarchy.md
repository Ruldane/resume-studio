# Source hierarchy and labeling

Reference for `company-intelligence-researcher`.

## Priority order

| Rank | Source type | Typical use | Label |
|---|---|---|---|
| 1 | Job posting (already in the job snapshot) | Role scope, team, stack, requirements | employer (authoritative for requirements) |
| 2 | Careers and team pages | Team mission, hiring context, working model | employer |
| 3 | Product and documentation pages | What the company sells, to whom | employer |
| 4 | Engineering blog, conference talks by employees | Architecture, practices, current initiatives | employer (dated) |
| 5 | Press releases, annual reports, regulatory filings | Announcements, scale, markets | employer or external (filings) |
| 6 | Reputable news and trade publications | Independent reporting | external |
| 7 | Review sites, forums, social posts | Opinions only | external (opinion); avoid in letters |

Higher rank wins for describing what the company says about itself. External sources are kept separate and
never silently override employer statements, or vice versa; conflicts are shown.

## Freshness

| Age of content (publication date, else fetch-visible date) | Label | Guidance |
|---|---|---|
| ≤ 12 months | current | Usable |
| 12–36 months | dated | Usable with care; say "in 2024" rather than present tense |
| > 36 months | stale | Avoid in employer-facing text unless historical |
| No visible date | undated | Usable for stable facts (what the product is), not for initiatives |

## What is useful for applications

- A concrete product, customer segment or problem the role works on.
- A stated team initiative that matches a candidate strength (for example a migration the candidate has done before).
- A stated engineering practice relevant to the role (code review culture, on-call model, open-source involvement).

## What to avoid

- Mission-statement paraphrase ("You are passionate about changing the world").
- Funding rounds, valuations or rankings unless directly relevant.
- Anything about individual employees, including the recruiter or hiring manager, unless the job posting names them.
- Speculation about internal problems, layoffs or strategy.

## Inference rules

An inference states its basis and stays internal:
"Inference: the role likely touches the routing product, because the posting mentions 'carrier routing APIs' and the product page describes route planning." It may inform strategy; it is never written as a company fact in a letter.

## Query hygiene

Queries use employer name, domain, role title and topic words only, for example
`"Halvorsen Freight" engineering blog streaming`. Never include candidate name, email, CV text or private project names.
