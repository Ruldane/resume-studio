# Priority wording guide

Reference for `job-requirement-extractor`. Priority must be supported by wording or section; heuristics are
labeled and user-editable.

## Section headings

| Heading examples | Default priority | Basis kind |
|---|---|---|
| Requirements, What you need, Must have, Minimum qualifications, Essential | must | section |
| Nice to have, Bonus points, Preferred qualifications, Desirable, Pluses | preferred | section |
| Responsibilities, What you'll do, Your role, In this job you will | other (type responsibility) | section |
| About you, Who you are | Use wording inside; else heuristic | heuristic |
| Benefits, Perks, About us | not requirements | — |

## Phrase signals (override section default when explicit)

| Signal | Priority |
|---|---|
| "must", "required", "need to have", "essential", "mandatory", "minimum of", "at least" | must |
| "strong", "proven", "solid" inside a requirements section | must (section) — the adjective alone does not raise priority |
| "preferred", "ideally", "a plus", "nice to have", "bonus", "desirable", "familiarity with" | preferred |
| "exposure to", "interest in", "willingness to learn" | other |
| "or equivalent experience" after a degree | credential stays as stated; add condition `equivalent_experience_accepted` |

## Heuristic fallback (label as heuristic)

Used only when no section or wording signal exists, for example a single paragraph posting:

1. Items in the first sentence describing the person, or repeated across the posting → must (heuristic).
2. Tools listed in a trailing "our stack" sentence → other (heuristic); the stack describes the environment, not necessarily a requirement.
3. Everything else → preferred (heuristic).

Always set `priorityBasis.kind = "heuristic"` and explain in `evidence`.

## Type cues

| Cue | Type |
|---|---|
| Named language, framework, tool, method | skill |
| "N+ years", "experience in/with", "track record of" | experience |
| Degree, certification, licence, clearance | credential |
| Location, on-site days, travel, shift, language fluency, right to work, start date | logistics |
| Action verbs describing the job ("You will design...") | responsibility |

A single bullet can yield several types: "3+ years of Python in a production environment" → experience
(with conditions `3+ years`, `Python`, `production environment`). Do not also create a separate Python skill
requirement unless Python is stated elsewhere.

## Repetition

Repeated mentions do not create additional requirements. Record extra spans in `notes`, and you may cite the
repetition as wording support for `must` priority.

## Flag but do not use

Requirements that appear discriminatory or unlawful in many jurisdictions (age ranges, "young team",
gender, nationality other than legally stated work authorization, health) are extracted verbatim with a
warning and never used to evaluate the candidate.
