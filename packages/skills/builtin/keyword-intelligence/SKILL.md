---
name: keyword-intelligence
description: Normalize a job's requirement phrases into canonical keyword clusters with exact source phrases, accepted aliases and acronyms (for example retrieval-augmented generation / RAG), related-but-distinct terms, category (hard skill, experience, credential, responsibility, domain vocabulary, logistics) and cluster weight, and report the exact/alias/semantic/absent keyword state of each cluster in a document. Use after requirement extraction and when auditing resume wording. Do not use to grade candidate competency or to add hidden or stuffed keywords.
license: Proprietary-ResumeStudio-Builtin
metadata:
  author: resume-studio
  version: "1.0.0"
  category: intelligence
  output-schema: KeywordClusterSet
---

# Keyword intelligence

## Purpose

Recruiters and parsers look for the employer's words; candidates often use different but equivalent words, and
sometimes similar-sounding words that mean something else. This skill builds the vocabulary map for one job:
which phrases are the same concept (aliases), which are related but must never be treated as equivalent
(distinctions), and how important each concept is. It also reports, for a given document, whether each cluster
appears exactly, as an accepted alias, only as a related concept, or not at all.

Keyword state describes the document's wording. It is not evidence of competency; that is the matcher's job.

## When to use

- Workflow stage 3, after `job-requirement-extractor` produces a `RequirementSet`.
- When `ats-auditor` or `comprehensive-resume-writer` needs to know which supported terms to use naturally.
- When the user asks "which keywords matter", "am I using their terms", "is X the same as Y for this job".

## When NOT to use

- To decide whether the candidate has a skill (`candidate-evidence-matcher`).
- To produce keyword lists for hidden text, white text, metadata stuffing or repeated keyword blocks: never.
- To rewrite resume text (writers use this output).

## Inputs

The host provides `RequirementSet` (from `job-requirement-extractor`) plus optional:

- `documentText?`: `{ documentId, versionId, blocks: [{ blockId, text }] }` for keyword-state reporting.
- `userCorrections[]`: prior user edits to clusters (merge, split, alias accepted or rejected).
- `aliasLexicon?`: host-curated alias table version (see `references/alias-and-distinction-rules.md`).

## Output contract

```json
{
  "schema": "KeywordClusterSet",
  "schemaVersion": 1,
  "status": "complete",
  "jobSnapshotId": "js-41",
  "clusters": [
    {
      "id": "kc-1",
      "canonical": "retrieval-augmented generation",
      "category": "hard_skill | experience | credential | responsibility | domain | logistics",
      "sourcePhrases": [ { "text": "RAG pipelines", "requirementId": "req-3", "spanId": "sp-14" } ],
      "aliases": [ { "term": "RAG", "kind": "acronym | spelling | synonym | version", "acceptedFor": "exact_equivalent" } ],
      "related": [ { "term": "semantic search", "relation": "component_of | broader | narrower | adjacent", "note": "Part of many RAG systems; not equivalent" } ],
      "distinctFrom": [ { "term": "fine-tuning", "reason": "Different technique; evidence of one is not evidence of the other" } ],
      "priority": "must | preferred | other",
      "weight": 3,
      "requirementIds": ["req-3"],
      "mentions": 2,
      "documentState": { "state": "exact | alias | semantic | absent", "blockIds": ["b-12"], "matchedTerm": "RAG" }
    }
  ],
  "warnings": [ { "severity": "info", "message": "'AI' is too broad to cluster; kept as domain vocabulary" } ],
  "needsInput": []
}
```

Rules: `weight` equals the highest-priority requirement in the cluster (3/2/1); repetition increases `mentions`,
never the number of clusters or the weight. `documentState` is present only when `documentText` is supplied.
`semantic` means only a related term appears; it is reported separately and never counted as coverage.

## Process

1. **Collect phrases.** Take each requirement's `phrase` and `conditions`. Split multi-concept phrases ("Python and SQL") into separate candidate terms, keeping the requirement link.
2. **Normalize.** Lowercase for comparison, strip version noise only when the version does not matter ("Python 3" → Python; but "Java 8" vs "Java 21" may matter if the posting emphasizes it), expand acronyms both ways.
3. **Cluster aliases** only when they are true equivalents: acronym/expansion, spelling variants, vendor renames, plural forms. Use the alias rules reference; when unsure, keep separate and mark as `related`.
4. **Record distinctions** explicitly for commonly confused pairs (Python/Java, Docker/Kubernetes, using an API/designing it, SQL/NoSQL, React/React Native, AWS/Azure). These protect the matcher and writers from false equivalence.
5. **Categorize** each cluster. Logistics clusters (location, language, work authorization) are kept separate and excluded from keyword coverage metrics.
6. **Assign priority and weight** from the linked requirements; carry `priorityBasis` implicitly through requirement IDs.
7. **Apply user corrections** (merge, split, accepted alias, rejected alias) and keep them stable.
8. **Report document state** if text is provided: exact phrase match first, then accepted alias, then related term (`semantic`), else `absent`. Match whole words and terms; do not count substrings ("Java" inside "JavaScript" is not a match).
9. **Return** with warnings for overly broad terms and ambiguous acronyms.

### Guidance for the strategy and draft steps

When this skill is loaded in a strategy or draft step, there is no separate cluster output: apply the
clustering in your head and use it to place terms.

- Pick the 15 to 20 job terms that matter most (must-haves first, then the most repeated nice-to-haves) and keep
  only those the evidence grades `direct` or `partial`.
- Place each supported must-have term in the summary or skills section and in the first or second bullet of
  the role or project that proves it. Use the employer's exact phrase where the evidence fits it; an accepted alias
  otherwise.
- No term more than three times in the whole resume. Never add a term the evidence does not support, even when it
  is a must-have; name the gap in the strategy risks instead.

## Evidence policy

- Keyword state is wording, not competency. Never upgrade a match grade because a keyword is present.
- Semantic relatedness is never equivalence. "Kubernetes" is not covered by "Docker"; "designed REST APIs" is not covered by "consumed REST APIs".
- No hidden keywords, white text, keyword blocks, repeated stuffing or ATS manipulation advice.
- Keep the employer's exact phrase; writers use it only where it is genuinely supported by evidence.
- Ambiguous acronyms (for example "PM", "ML" in some contexts, "CRM") are resolved from posting context or flagged.

## Examples

### Valid output (cluster)

```json
{
  "id": "kc-4",
  "canonical": "kubernetes",
  "category": "hard_skill",
  "sourcePhrases": [ { "text": "Kubernetes (K8s) in production", "requirementId": "req-7", "spanId": "sp-22" } ],
  "aliases": [ { "term": "K8s", "kind": "acronym", "acceptedFor": "exact_equivalent" } ],
  "related": [ { "term": "Docker", "relation": "adjacent", "note": "Container runtime/tooling; not orchestration" } ],
  "distinctFrom": [ { "term": "Docker Compose", "reason": "Local multi-container tool; not evidence of Kubernetes" } ],
  "priority": "must",
  "weight": 3,
  "requirementIds": ["req-7"],
  "mentions": 1,
  "documentState": { "state": "semantic", "blockIds": ["b-30"], "matchedTerm": "Docker" }
}
```

Why valid: correct alias, explicit distinction, and the document is reported as `semantic` (not covered) because only Docker appears.

### Invalid output

```json
{
  "canonical": "containers",
  "aliases": [ { "term": "Docker" }, { "term": "Kubernetes" }, { "term": "OpenShift" } ],
  "documentState": { "state": "exact" },
  "suggestion": "Add a hidden line 'Kubernetes Kubernetes K8s' in white text to pass ATS filters"
}
```

Why invalid: merges distinct technologies into one cluster, reports false coverage, and recommends hidden keyword stuffing.

## Evaluation rubric

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| Alias precision | Merges distinct concepts | Mostly correct, few over-merges | Only true equivalents merged |
| Distinction coverage | None recorded | Obvious pairs only | Confusable pairs recorded with reasons |
| Weight discipline | Repetition inflates weight or clusters | Minor duplication | Weight from priority; repetition counted as mentions |
| Document state accuracy | Substring or semantic counted as exact | Occasional false alias | Whole-term matching, semantic separated |
| Integrity | Suggests stuffing or hidden text | Neutral | Explicitly natural, supported usage only |

## Failure modes and escalation

- Requirement set empty or unvalidated: `blocked`; run `job-requirement-extractor` first.
- Unknown proprietary term (internal product name): keep verbatim as its own cluster with category `domain` and a note.
- Ambiguous acronym with no context: keep separate, warn, and ask the user if it affects a must-have.
- User correction conflicts with a distinction rule (user merges Docker and Kubernetes): apply the user's cluster for wording purposes but keep the distinction note visible to the matcher, and add a warning.
