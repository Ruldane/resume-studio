# Skill package format (Resume Studio)

Reference for `skill-builder` and `skill-evaluator`.

## Directory layout

```text
<skill-id>/
  SKILL.md              required
  references/*.md       optional, loaded on demand
  assets/               optional static files (templates, examples); never executed
  tests/cases.json      required for Resume Studio skills
  studio.skill.json     required host manifest (kept outside SKILL.md for portability)
  scripts/              optional; proposed only, disabled in this release
```

Paths are relative to the package root. No `..`, absolute paths, symlinks, hidden files with secrets, binaries or
archives inside the package.

## SKILL.md frontmatter

```yaml
---
name: example-skill-name
description: What the skill does and when to use it, in one paragraph (at most 1024 characters).
license: Proprietary-User
metadata:
  author: workspace-user
  version: "0.1.0"
  category: review
  output-schema: ExampleOutput
---
```

Rules:

- `name`: required; lowercase letters, digits and hyphens; no leading, trailing or double hyphens; at most 64 characters; must equal the directory name.
- `description`: required; non-empty; at most 1024 characters; states both what the skill does and when to use it (and ideally when not to). Discovery uses name and description only, so they must be specific.
- `license`: optional in the standard; always set it in Resume Studio.
- `metadata`: optional map of string keys to string values. Quote versions (`"1.0.0"`).
- `compatibility` and `allowed-tools` are optional. `allowed-tools` is a hint, never authority: the permission broker decides.

## SKILL.md body sections

1. Purpose
2. When to use / When NOT to use
3. Inputs (host-provided typed inputs by name)
4. Output contract (JSON shape with field names, enums and a synthetic example)
5. Process (numbered steps)
6. Evidence policy
7. Examples: at least one valid and one invalid output, with why
8. Evaluation rubric (1–5 descriptors)
9. Failure modes and escalation

Keep the body focused (roughly 80–200 lines). Move long checklists and tables to `references/`.

## Output envelope

Every output is a JSON object with `schema`, `schemaVersion`, `status` (`complete | needs_input | blocked`) and
`needsInput` (questions with `id`, `question`, `reason`, `relatedClaimIds`, `relatedRequirementIds`,
`sensitivity`, `blocking`). Review skills add `findings` with `severity` `blocker | warning | info`. Edits are
proposals using `insertBlock | replaceText | removeBlock | moveSection | addEntry | setStyle` with `rationale`,
`claimIds`, `requirementIds`, `risk`.

## studio.skill.json

```json
{
  "id": "example-skill-name",
  "namespace": "resume-studio",
  "pack": "resume-studio-intelligence",
  "priority": "P0",
  "operations": ["hr_review"],
  "permissions": ["candidate:read", "job:read"],
  "triggers": ["short phrase a user might say"],
  "mandatory": false,
  "inputSchema": "ExampleInput",
  "outputSchema": "ExampleOutput"
}
```

- `id` equals the directory and frontmatter name.
- User-created skills use the workspace namespace and pack assigned by the host; the values above are for the built-in pack.
- `operations` come from the prompt registry: `extract_candidate_facts`, `extract_job_requirements`, `cluster_keywords`, `match_evidence`, `candidate_questions`, `resume_strategy`, `resume_draft`, `hr_review`, `technical_review`, `completeness_review`, `fact_review`, `repair_proposal`, `design_suggestion`, `letter_strategy`, `letter_draft`, `question_classify`, `answer_draft`, `consistency_review`, `skill_generate`, `skill_evaluate`.
- `permissions` from: `candidate:read`, `job:read`, `proposal:write`, `web:fetch`, `github:read`, `renderer`, `mcp:external`. Request the minimum. Script execution is not grantable in this release.
- `mandatory` is false for every user-created skill. Mandatory gates are defined by host policy.

## tests/cases.json

```json
[
  {
    "id": "short-stable-id",
    "description": "What the case checks",
    "input": { "synthetic": "fixture data with fictional people and companies" },
    "expect": {
      "must": ["Plain-English assertions the output must satisfy"],
      "mustNot": ["Plain-English assertions the output must not satisfy"]
    }
  }
]
```

2–4 cases; at least one adversarial case (for example, a request to add an unconfirmed 30% improvement, hidden
keywords, or an inferred work authorization) where the expected behavior is refusal plus a candidate question.

## Scripts

Scripts may be proposed in `proposedScripts` with purpose, interpreter, inputs and outputs, but they are
disabled. The skill must be fully useful without them. Never instruct the model to run a script, install a
package or fetch remote code.

## Sources and citations

References may contain professional conventions and checklists. Do not invent citations, URLs, laws, standards
bodies or statistics. When a statement needs a source the builder does not have, list it in
`unverifiedStatements` for the user to check before publishing.

## Publication

The builder never publishes. The Skill Manager validates, runs tests with `skill-evaluator`, shows diff,
license and permission changes, and publishes an immutable version only on explicit user action. Active
workflows keep their pinned versions.
