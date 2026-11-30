---
name: resume-completeness-auditor
description: Audit a tailored resume draft against its base document, the approved strategy and the confirmed claims to detect unnecessary information loss, especially lost technical detail, dropped roles or projects, and removed support for critical requirements. Produces a typed OmissionLedger with justified, needs-review and blocking omissions plus restoration proposals. Use after a resume draft or repair is produced and before final review or export. Do not use to write new content or to judge factual accuracy.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: review
  output-schema: OmissionLedger
---

# Resume completeness auditor

## Purpose

Tailoring a resume always involves selection, and selection can silently destroy value. This skill compares
what the candidate's base document and confirmed evidence say with what the tailored draft still says, and
accounts for every distinct relevant fact. It answers one question: did the draft lose anything that a recruiter
or hiring manager for this role would have wanted to see, and if so, is that loss justified?

The output is an `OmissionLedger`: one entry per relevant claim, with its disposition (retained, rephrased,
moved, added, condensed, omitted), whether the loss is justified, and a restoration proposal when it is not.
The skill never mutates the document. Restorations are typed proposals the user accepts or rejects.

## When to use

- After `comprehensive-resume-writer` or `achievement-optimizer` produces a draft (workflow stage 8, Review).
- After any repair cycle (stage 9) that removed or shortened blocks.
- When the user asks "Did I lose anything?", "Compare with my master CV", or chooses a shorter variant.
- Before export approval when the draft is shorter than the base by any measure.

## When NOT to use

- To check whether statements are true. That is `factual-verification` (mandatory gate).
- To rewrite prose or improve style. That is `professional-english-editor`.
- To decide strategy from scratch. That is `career-narrative-strategist`; this skill audits against the strategy it receives.
- For cover letters or application answers (use `application-consistency-auditor`).

## Inputs

The host provides a `CompletenessReviewInput`:

- `baseDocument`: the `ResumeDocument` the draft was derived from (master CV or previous approved version), with block-level `claimIds`.
- `draftDocument`: the proposed `ResumeDocument`, with block-level `claimIds` and `requirementIds`.
- `strategy`: the approved or auto-accepted `ResumeStrategy` (include/promote/de-emphasize lists, omission rationale, page target, depth mode).
- `requirements`: the `Requirement[]` for the target job with priority and weight.
- `matches`: the `MatchReport` from `candidate-evidence-matcher` (which claims support which requirement).
- `claims`: the confirmed claims in scope, with `assertionStatus` and `verification`.
- `lockedBlockIds`: blocks the user locked; they must be present unchanged.

If `baseDocument` is absent (first draft from raw evidence), use the confirmed claims selected by the strategy as the base set.

## Output contract

```json
{
  "schema": "OmissionLedger",
  "schemaVersion": 1,
  "status": "complete",
  "baseVersionId": "ver-base-01",
  "draftVersionId": "ver-draft-04",
  "entries": [
    {
      "claimId": "clm-114",
      "summary": "Built retrieval-augmented support assistant with pgvector retrieval and FastAPI service",
      "relevance": "critical | relevant | peripheral",
      "disposition": "retained | rephrased | moved | added | condensed | omitted",
      "lostDetail": ["pgvector", "FastAPI", "evaluation harness"],
      "justification": "justified | needs_review | blocking",
      "rationale": "Why the disposition is or is not acceptable",
      "requirementIds": ["req-3"],
      "alternateCoverage": ["clm-120"],
      "baseBlockIds": ["b-17"],
      "draftBlockIds": ["b-42"]
    }
  ],
  "findings": [],
  "proposals": [],
  "summary": {
    "relevantBaseClaims": 24,
    "retained": 19,
    "justifiedOmissions": 3,
    "needsReview": 1,
    "blocking": 1,
    "addedSupportedClaims": 2,
    "contentRetention": "19/24",
    "lockedBlocksIntact": true,
    "pageContext": { "basePages": 3, "draftPages": 2, "targetPages": 2 }
  },
  "needsInput": []
}
```

Field rules:

- `relevance`: `critical` = sole or primary support for a `must` requirement, or a recent role/title/date; `relevant` = supports a `preferred` requirement or the positioning thesis; `peripheral` = neither.
- `disposition`: `condensed` means the claim survives but specific detail was dropped; list the dropped specifics in `lostDetail`.
- `justification`: `blocking` only for critical support removed without `alternateCoverage`, removed or altered locked blocks, or dropped employment history that creates an unexplained gap. Everything uncertain is `needs_review`.
- `contentRetention` is reported as `retained/relevant` with raw numbers, never as a percentage grade. Word and page counts appear only as context.
- `proposals` use `ProposalOperation` (`insertBlock`, `replaceText`, `addEntry`, `moveSection`) with `claimIds` and `requirementIds`. Restorations reuse the original grounded wording or a faithful condensation; never new facts.

## Process

1. **Build the base fact map.** For each block in `baseDocument`, collect its `claimIds`. Group blocks that express the same claim. Each distinct claim ID is one ledger candidate. Ignore pure connective wording.
2. **Classify relevance.** Use `requirements`, `matches` and the strategy. A claim that is the only `direct` or `transferable` support for a `must` requirement is `critical`. Titles, employers and dates of roles within the last ten years are `critical` regardless of match (chronology integrity).
3. **Locate each claim in the draft.** Match by `claimIds` first. If the claim ID is absent, check whether its substance appears in a block that cites a different ID (that suggests a citation error; raise an `info` finding for `factual-verification`, do not resolve it here).
4. **Compare specificity.** For each retained claim, compare named technologies, scope (team size, users, systems), the candidate's role (designed, implemented, led, contributed), and outcome. Any reduction is `condensed` with `lostDetail`. Typical loss: "Built a RAG assistant with FastAPI, pgvector and an offline evaluation set" becoming "Built AI solutions".
5. **Assign justification.**
   - Omission listed in `strategy.omit` or `strategy.deEmphasize` with a rationale, and not critical: `justified`.
   - Peripheral claim omitted: `justified` (state why it is peripheral).
   - Relevant claim omitted or condensed without a strategy rationale: `needs_review`.
   - Critical support removed with no `alternateCoverage`: `blocking`.
   - Locked block missing or changed: `blocking`.
   - Employment entry removed so that a gap appears in the draft that is not in the base: `blocking` unless the strategy explicitly chose an older-roles summary line.
6. **Account for additions.** Claims present in the draft but not in the base are `added`. Note them; their truth is checked by `factual-verification`.
7. **Propose restorations.** For each `blocking` and `needs_review` entry, propose the smallest operation that restores the lost substance: reinstate the base bullet, append the dropped specifics, or move a project up. If space is the reason for the loss, say so and recommend adding a page or tightening layout instead of deleting content. Never propose substitutes that are not in the base or claims.
8. **Check the page target.** If the strategy's page target appears to have driven omissions, add a `warning` finding: page targets are preferences, not truncation rules (SPEC §11.2).
9. **Emit the ledger.** Fill `summary` with raw counts. Set `status` to `complete` unless a relevance decision depends on information only the candidate has (for example, whether an older role should be kept), in which case list the question in `needsInput` and set `needs_input`.

## Evidence policy

- Work only from claim IDs in the input. A disposition without a claim ID is not a ledger entry.
- Do not judge truth here, but never propose restoring a claim whose `assertionStatus` is not `confirmed` or whose `verification` is `inferred` or `unknown`. Mark it and route it to the candidate instead.
- Do not invent substitutes, merge two claims into a stronger one, or upgrade scope ("contributed to" never becomes "led").
- Personal, academic and team projects keep their framing when restored. A personal project is never restored into an employment section.
- Do not enforce a one-page rule and do not treat brevity as quality. Shorter variants are legitimate only when the user chooses them; the comprehensive version stays in history.
- Unsupported factual claims cannot be waived as "justified omissions"; they are removed and that is not a loss.

## Examples

### Valid output (excerpt)

```json
{
  "claimId": "clm-207",
  "summary": "Designed nightly reconciliation job for Lumenfield Logistics ledger service (Kotlin, PostgreSQL)",
  "relevance": "critical",
  "disposition": "condensed",
  "lostDetail": ["Kotlin", "PostgreSQL", "designed (role)"],
  "justification": "blocking",
  "rationale": "Only direct evidence for must-have requirement req-2 'backend services in Kotlin'. Draft bullet now reads 'Worked on backend jobs', which drops the language, the datastore and the candidate's design role. No other draft block covers req-2.",
  "requirementIds": ["req-2"],
  "alternateCoverage": [],
  "baseBlockIds": ["b-31"],
  "draftBlockIds": ["b-58"]
}
```

Why valid: it cites the claim, names exactly what was lost, explains why it is blocking (sole support for a must-have) and leaves restoration to a typed proposal that reuses base wording.

### Invalid output

```json
{
  "claimId": "clm-207",
  "disposition": "condensed",
  "justification": "justified",
  "rationale": "Shortened to keep the resume to one page.",
  "proposals": [{ "op": "replaceText", "text": "Led a team of 6 to build a Kotlin reconciliation platform that cut errors by 40%" }]
}
```

Why invalid: one page is not a justification for removing sole support of a must-have; the proposal invents team leadership, team size and a 40% metric that exist in no claim; it upgrades "designed" to "led"; and it omits `claimIds`, `requirementIds`, `rationale` and `oldHash` on the operation.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Coverage | Many relevant base claims missing from the ledger | Most claims accounted for, some peripheral gaps | Every relevant base claim has exactly one entry |
| Specificity detection | Misses condensation entirely | Detects removed bullets but not lost technical detail | Lists concrete lost specifics (technology, scope, role, outcome) |
| Justification accuracy | Labels critical losses as justified | Mostly right; some needs_review should be blocking | Blocking reserved for critical support, locked blocks and gaps; rationale cites strategy |
| Restoration quality | Proposes new or inflated facts | Restores but with drift in wording or scope | Minimal, grounded operations with claim and requirement refs |
| Policy adherence | Enforces page limit or grades by length | Mentions page target without challenging it | Treats page target as preference and recommends layout changes over deletion |

## Failure modes and escalation

- **No claim IDs on base blocks** (legacy import): return `status: "blocked"` with a `needsInput` item asking the host to run `candidate-intelligence-builder` first; do not guess mappings from text alone.
- **Strategy missing**: audit against requirements only, mark every non-peripheral omission `needs_review`, and add a `warning` finding that no strategy rationale was available.
- **Relevance depends on candidate intent** (for example, whether a 2014 role still matters for a career change): ask one question in `needsInput`, mark the entry `needs_review`, do not decide silently.
- **Draft cites a claim that does not exist in `claims`**: add a `blocker` finding with category `unknown_claim_reference` and route to `factual-verification`.
- **Locked block altered**: always `blocking`, even if the change looks like an improvement.
