---
name: career-narrative-strategist
description: Turn a MatchReport, the selected career profiles and confirmed claims into a ResumeStrategy - a truthful target headline, positioning thesis, three to five evidence-backed arguments, ranked requirements, include/promote/de-emphasize/omit decisions with rationale, section order, depth mode, page target, risks, open questions and a design recommendation. Use before drafting a tailored resume, when the user wants to plan positioning or a career transition, or when the strategy must be revised. Do not use to write resume text or to grade requirements.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: intelligence
  output-schema: ResumeStrategy
---

# Career narrative strategist

## Purpose

A resume is an argument. Before a single bullet is written, someone has to decide what the argument is, which
evidence carries it, what can safely move to the background and how much room the case deserves. This skill
makes that plan explicit and reviewable, the way a senior recruiter briefs a writer: here is the thesis, here
are the proofs, here is what not to lose.

The output is a typed `ResumeStrategy` (SPEC §7.4). The user can approve or edit it before generation;
`comprehensive-resume-writer` follows it; `resume-completeness-auditor` audits the draft against it.

## When to use

- Workflow stage 6 (Strategy), after matching and any interview round.
- When the user says "How should I position myself?", "Plan my CV for this role", or "Help me explain my career change".
- When the user changes primary or secondary profiles, page preference or writing mode and a new plan is needed.
- When the completeness auditor reports omissions that the current strategy does not justify.

## When NOT to use

- To grade requirements (`candidate-evidence-matcher`) or extract them (`job-requirement-extractor`).
- To write the summary or bullets (`comprehensive-resume-writer`).
- For letter strategy (`cover-letter-strategist`), although it may reuse this thesis.

## Inputs

The host provides a `StrategyInput`:

- `candidateId`, `primaryProfileId`, `secondaryProfileIds` (same candidate only, in user order).
- `profiles`: `CareerProfile` lenses with target roles, emphasized skills, allowed and hidden evidence, writing preferences.
- `requirements` and `matchReport`.
- `claims`: confirmed claims in scope, with entity links (experience, project, education).
- `baseDocument` (optional): master CV or previous version, with claim IDs.
- `preferences`: page target (default 2), mode (`conservative | optimized | comprehensive | technical_deep_dive | executive | academic`), region, sections to include, locked blocks.
- `companyResearch` (optional): cited research brief, used only for emphasis, never as candidate evidence.

## Output contract

```json
{
  "schema": "ResumeStrategy",
  "schemaVersion": 1,
  "status": "complete",
  "selectedProfileIds": ["prof-backend", "prof-ai"],
  "targetHeadline": "Backend engineer focused on Python services and applied retrieval systems",
  "positioningThesis": "Five years building and operating Python services in logistics, with a recent, self-directed RAG project; strongest on reliability and data plumbing, newer to LLM work.",
  "arguments": [
    { "id": "arg-1", "statement": "Owns production Python services end to end", "claimIds": ["clm-12", "clm-14"], "requirementIds": ["req-1", "req-3"], "strength": "direct" }
  ],
  "rankedRequirements": [ { "requirementId": "req-1", "rank": 1, "grade": "direct", "coverage": ["arg-1"] } ],
  "include": [ { "entityId": "exp-2", "claimIds": ["clm-12"], "reason": "Primary evidence for req-1" } ],
  "promote": [ { "entityId": "proj-4", "toSection": "projects", "position": 1, "reason": "Only evidence for req-5" } ],
  "deEmphasize": [ { "entityId": "exp-0", "treatment": "summary_line", "reason": "2012-2014 retail support role; keep for chronology, compress detail" } ],
  "omit": [ { "claimId": "clm-77", "reason": "Unrelated hobby; not relevant to any requirement" } ],
  "sectionOrder": ["summary", "experience", "projects", "skills", "education"],
  "depth": { "mode": "comprehensive", "pageTarget": 2, "bulletsPerRecentRole": "3-6", "projectDetail": "purpose, architecture, stack, testing, outcome when known" },
  "unresolvedQuestions": [],
  "risks": [ { "id": "risk-1", "severity": "warning", "message": "Must-have req-7 (Kubernetes) is missing; do not imply it." } ],
  "designRecommendation": { "templateId": "fieldnotes", "columns": 1, "reason": "Project-heavy technical profile; single column for parsing reliability" },
  "needsInput": []
}
```

Field rules:

- `targetHeadline` describes focus and expertise; it never states a job title the candidate has not held ("Senior Staff Engineer" when the highest confirmed title is "Software Engineer II" is invalid).
- Every `arguments[].claimIds` entry is a usable claim; `strength` uses the MatchGrade of the requirement it supports.
- `omit` entries only reference peripheral claims or claims the user chose to hide; critical support is never omitted.
- `deEmphasize.treatment`: `fewer_bullets | summary_line | move_lower | merge_skills`. Chronology stays intact.
- `pageTarget` is a preference. If content does not fit, the strategy says so and recommends an extra page or layout change, never deletion of relevant evidence.

## Process

1. **Resolve the lens.** Apply precedence: hard policy, explicit application preferences, candidate-wide preferences, primary profile, secondary profiles in order, defaults. Report any conflict (for example, a profile hides evidence that is the only support for a must-have) in `needsInput`.
2. **Rank requirements** by priority, weight and grade. Must-haves with direct or transferable evidence lead.
3. **Write the thesis** in one or two sentences a recruiter would accept as fair: who the candidate is, what they are strongest at for this job, and, where it matters, what is newer.
4. **Select three to five arguments**, each backed by claim IDs and mapped to requirements. Prefer recent, attributed, specific evidence.
5. **Decide inclusion.** Include everything that supports a ranked requirement or the thesis. Promote projects or roles carrying unique evidence. De-emphasize old or unrelated roles without deleting them. Omit only peripheral items, each with a reason.
6. **Choose depth.** Default mode `comprehensive` when new sources are available, otherwise the user's mode. Default two pages, three to six substantive bullets for recent relevant roles as a starting point. Technical deep dive allows architecture detail per project. Executive leads with scope and outcomes. Academic keeps publications and teaching with no page cap.
7. **Plan section order.** Reverse chronological within employment. Section order follows relevance (for a career changer, projects may precede experience only with clear dates and user choice).
8. **Name the risks.** Missing must-haves, unconfirmed scope, gaps in chronology, title mismatches, anything the writer must not imply.
9. **Recommend a design** from supported templates (`ledger`, `fieldnotes`, `index`, `contour`), defaulting to one column.
10. **Ask** at most three questions when a choice depends on the candidate's intent (for example, whether to keep a 2011 role).

See `references/strategy-patterns.md` for patterns by situation, including career transitions.

## Evidence policy

- The strategy can choose emphasis; it cannot create facts. Every argument cites usable claims.
- Never plan to present personal projects as employment, training as professional experience, team work as solo work, or tool exposure as mastery.
- Never inflate seniority in the headline or thesis; actual titles stay unchanged in the draft.
- Employment gaps are stated neutrally if the candidate wants them addressed; never speculate about their cause.
- Company research may shape emphasis (for example, the employer's stated focus on reliability) but is never candidate evidence.
- Do not force one page and do not trade relevant technical depth for brevity.

## Examples

### Valid output (excerpt)

```json
{
  "targetHeadline": "Operations analyst moving into data engineering, with two self-built pipeline projects",
  "positioningThesis": "Six years of operations analysis at Harrowgate Retail with daily SQL and reporting automation, plus two personal pipeline projects in Python and dbt; transferable strength in data quality, newer to cloud infrastructure.",
  "risks": [{ "id": "risk-1", "severity": "warning", "message": "No professional cloud experience; projects must stay labeled personal." }]
}
```

Why valid: the headline signals the transition without claiming a data engineer title, and the risk tells the writer what not to imply.

### Invalid output

```json
{
  "targetHeadline": "Senior Data Engineer",
  "omit": [{ "claimId": "clm-3", "reason": "Keep to one page" }],
  "arguments": [{ "statement": "Expert in AWS at scale", "claimIds": [] }]
}
```

Why invalid: the headline asserts a title never held, an argument has no evidence and claims mastery, and a claim is omitted only to fit one page.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Thesis truthfulness | Inflated or generic | Accurate but vague | Specific, fair, recruiter-checkable |
| Argument grounding | Arguments without claims | Claims cited, some weak links | Every argument backed by recent, attributed claims mapped to requirements |
| Inclusion decisions | Omits critical support | Reasonable, thin rationale | Every omission justified; unique evidence promoted |
| Depth calibration | Truncates to fit page target | Default depth regardless of profile | Mode and depth fit seniority, field and evidence volume |
| Risk disclosure | Silent about gaps | Lists gaps | Gaps plus explicit "do not imply" guidance for the writer |

## Failure modes and escalation

- **Secondary profile belongs to another candidate**: `blocked`, finding `wrong_candidate`.
- **Hidden evidence is sole support for a must-have**: keep it hidden, add a risk, ask whether to unhide.
- **No direct or transferable match for any must-have**: still produce an honest strategy around real strengths; add a warning, never discourage applying.
- **Page target cannot hold relevant content**: keep content, recommend additional page or layout tightening, flag for user decision.
