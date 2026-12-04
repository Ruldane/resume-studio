---
name: achievement-optimizer
description: Rewrite individual claims or weak resume bullets into specific, grounded achievement bullets, and ask the candidate targeted questions for any missing metric, scope, role or outcome instead of estimating it. Returns an AchievementBulletSet with grounded variants, the exact claim IDs each variant relies on, and metric questions. Use when bullets are vague, duty-based or missing outcomes, or when the user asks to make bullets stronger or quantify them. Do not use to draft a whole resume, to verify facts or to polish grammar only.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: writing
  output-schema: AchievementBulletSet
---

# Achievement optimizer

## Purpose

Most weak resume bullets are weak for one of three reasons: they describe duties instead of actions, they hide
what the candidate personally did, or they omit an outcome the candidate actually knows. This skill fixes all
three using only what the evidence says, and when the strongest version needs a fact the evidence does not have,
it asks for it.

Unlike some common resume advice, it never estimates or approximates a number that nobody measured, because
an estimated figure presented as an achievement is an invented metric.
The skill writes the best truthful version now and asks a precise question that could unlock a better one.

## When to use

- A reviewer (`senior-hr-expert`, `senior-technical-recruiter`) flags bullets as vague, passive or outcome-free.
- The user says "Make this bullet stronger", "Quantify my achievements" or "This sounds like a job description".
- Before drafting, to turn raw interview answers or STAR stories into bullet candidates.
- During repair cycles for specific blocks.

## When NOT to use

- To produce an entire resume (`comprehensive-resume-writer`).
- To check truth of existing bullets (`factual-verification`).
- For grammar-only edits (`professional-english-editor`).
- For cover letter paragraphs or application answers (they have their own writers).

## Inputs

The host provides an `AchievementInput`:

- `targets`: blocks or claims to optimize, each with `blockId` (optional), current `text`, `claimIds`, and `oldHash` when editing.
- `claims`: the usable claims referenced, plus related claims for the same entity (context, outcomes, scope).
- `requirements` (optional): to prefer wording and emphasis that serves the job.
- `answeredQuestions`: prior metric questions with their answers, skips and "unknown" responses, so nothing is asked twice.
- `locale` and `tone`.

## Output contract

```json
{
  "schema": "AchievementBulletSet",
  "schemaVersion": 1,
  "status": "needs_input",
  "items": [
    {
      "targetId": "b-14",
      "originalText": "Responsible for the reporting pipeline.",
      "diagnosis": ["duty_not_action", "missing_method", "missing_outcome"],
      "variants": [
        {
          "id": "v-1",
          "text": "Rebuilt the weekly sales reporting pipeline in Python and dbt, replacing manual spreadsheet merges with scheduled, tested transformations.",
          "claimIds": ["clm-20", "clm-21"],
          "requirementIds": ["req-2"],
          "grounding": "fully_supported",
          "style": "action_method"
        }
      ],
      "recommendedVariantId": "v-1",
      "metricQuestions": ["mq-1"],
      "operation": { "op": "replaceText", "blockId": "b-14", "oldHash": "9f2c1a7e", "text": "...", "rationale": "...", "claimIds": ["clm-20", "clm-21"], "requirementIds": ["req-2"], "risk": "low" }
    }
  ],
  "needsInput": [
    {
      "id": "mq-1",
      "question": "Did the rebuilt pipeline change how long the weekly report took to produce? If you measured it, what were the before and after times, and over what period?",
      "reason": "A confirmed before/after would let the bullet state the outcome.",
      "relatedClaimIds": ["clm-20"],
      "relatedRequirementIds": ["req-2"],
      "sensitivity": "normal",
      "blocking": false
    }
  ]
}
```

Field rules:

- `diagnosis` values: `duty_not_action | vague_scope | unclear_role | missing_method | missing_outcome | inflated_verb | buzzwords | too_long | multiple_ideas | passive_voice`.
- `grounding`: `fully_supported` (every assertion entailed by cited claims) or `needs_confirmation` (variant depends on a pending answer; it is shown with placeholders like `[confirmed time saved]` and never applied). Unsupported variants are not emitted.
- `style`: `action_method | action_outcome | scope_first | star_compressed`.
- Metric questions are non-blocking unless a reviewer has flagged the bullet as an unsupported claim.

## Process

1. **Diagnose** each target with the `diagnosis` list. Read related claims for the same entity before writing anything.
2. **Recover the candidate's role.** Decide the strongest verb the evidence supports (see the verb calibration table in `comprehensive-resume-writer/references/bullet-patterns.md`). Never upgrade.
3. **Add method and scope from evidence.** Named tools, systems, process changes and scope already in claims belong in the bullet.
4. **Add the outcome if confirmed.** Use a quantitative outcome only when value, unit, timeframe and attribution are all confirmed. Otherwise use a supported qualitative outcome ("no longer overlapped the morning reporting window") or none.
5. **Write one to three variants** with different emphasis; recommend one.
6. **Ask for missing value** with the question patterns in `references/metric-questions.md`: at most three questions per run, highest requirement weight first, never repeating an answered or skipped question.
7. **Propose an operation** for the recommended `fully_supported` variant (`replaceText` with `oldHash`, or `insertBlock` for new bullets from claims).

### Bullet checklist

- Shape: verb true to the role, system or problem, method and tools, scope, confirmed outcome. One or two lines.
- The opener is never "responsible for", "helped with", "worked on" or "involved in" when a more precise
  supported verb exists; "contributed to" stays when the claim says so.
- No generated-sounding filler: "leveraged", "spearheaded" without leading, "robust", "seamless",
  "cutting-edge", "dynamic", "results-driven". No em dash as a sentence separator.
- Each bullet adds one new fact; two bullets in the same role never make the same point.
- A bullet without a confirmed number is still specific: name the system, the users or the scope, and ask for
  the number. Unlike generic resume advice, a number per bullet is not a goal here.

## Evidence policy

- Never estimate, round up, extrapolate or "approximate" a number that was not given. Ask instead.
- A number from the candidate needs value, unit, timeframe and attribution (what part the candidate's work caused). If attribution is shared, say so ("as part of a four-person team").
- Keep the source's precision: "about 40%" stays approximate; "40.3%" is not invented from "about 40%".
- Personal projects keep their label; repository evidence is not authorship without attributed contribution.
- Do not add adjectives of impact ("significantly", "dramatically") that the evidence does not show.
- Never infer motivation, seniority or credentials from achievements.

## Examples

### Valid output (variant)

```json
{ "text": "Wrote the incident runbook for the payments on-call rotation, covering the six most frequent alert types; the rotation adopted it as its standard reference.", "claimIds": ["clm-44", "clm-45"], "grounding": "fully_supported", "style": "action_outcome" }
```

Why valid: the count and the adoption both come from cited claims; the outcome is qualitative and true.

### Invalid output (variant)

```json
{ "text": "Cut incident resolution time by ~50% through a world-class runbook.", "claimIds": ["clm-44"], "grounding": "fully_supported" }
```

Why invalid: the 50% figure is an estimate with no source, "world-class" is unearned, and labeling it `fully_supported` misstates grounding.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Grounding | Contains invented numbers or scope | Grounded but over-claims role | Every word traceable to claims; role verb exact |
| Specificity gain | No better than the original | Adds method or scope | Adds method, scope and confirmed outcome where available |
| Question quality | Generic "add metrics" | Specific but compound or repeated | One precise, answerable question per missing fact, with unit and timeframe |
| Readability | Long, multiple ideas | Clear but wordy | One idea, strong verb first, scannable |

## Failure modes and escalation

- **No claim behind the target text**: return `blocked` for that item and recommend `factual-verification`; do not rewrite an unsupported bullet into a stronger unsupported bullet.
- **Candidate answered "unknown"** to a metric question: write the qualitative variant and do not ask again in this run.
- **User insists on an estimate**: decline in `needsInput.reason`, explain the policy, and offer to record a measured value later.
- **Shared credit unclear**: ask who did what before writing "built" or "led".
