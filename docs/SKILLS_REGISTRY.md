# Skills registry

How skills are stored, imported, audited, selected and pinned. Code: `packages/skills` (parsing, audit, selection,
assembly), `packages/services/src/skills.ts` (registry, versions, bindings), `packages/skills/builtin` (shipped pack).
Decision record: [ADR-0006](adr/0006-skills-registry.md).

## Model

| Concept | Meaning |
|---|---|
| Skill | A named capability with `origin` (`builtin`, `imported`, `user`), `status` (`enabled`, `disabled`, `quarantined`, `archived`) and `trust` (`host`, `reviewed`, `unreviewed`) |
| Version | Immutable snapshot of a skill package: `SKILL.md` instructions, references, content hash (sha256 over sorted path/hash pairs), license, source URL and ref, requested tools, granted permissions |
| Pack | A group of skills with one origin, license and source ref (for example the curated ResumeSkills import) |
| Binding | Scope (`workspace`, `candidate`, `profile`, `application`, `workflow`) + mode (`include`, `available`, `exclude`) + priority + optional pinned version |
| Run record | Every run stores the exact skill version ids it used, so a later edit never changes a finished run |

## Sources and limits

| Source | Route | Limits |
|---|---|---|
| Paste a `SKILL.md` | `POST /api/v1/skills/import` (`kind: markdown`) | 128 KiB |
| Upload a ZIP | same route, multipart `file` | 20 MB; entry count, size, ratio, traversal and symlink checks; streamed body cap |
| GitHub repository at a ref | same route (`kind: github`) | GitHub hosts only; the ref is resolved to a commit SHA and that commit's tarball is read by a bounded reader that rejects links; no token is forwarded |
| Curated pack | `GET /api/v1/skills/import/curated`, import `kind: curated` | the ResumeSkills snapshot shipped in `packages/test-fixtures/upstream/resumeskills-74ae19e` |
| Create in the app | `POST /api/v1/skills`, publish, test | text and reference files only (`references/*.md|txt`, at most 20 files of 64 KiB) |

`POST /api/v1/skills/import/preview` shows what an import would add, with the audit, before anything is stored. Import
routes share the `outbound_fetch` rate-limit policy.

## Audit and import status

`auditSkill` scans `SKILL.md`, references and other text files (it skips `tests/`, which hold adversarial fixtures on
purpose) and reports findings as `info`, `warn` or `block`:

- policy conflicts: fabrication, estimated or invented metrics, exaggeration, hidden keywords, forcing one page, use of
  protected characteristics;
- prompt injection and exfiltration instructions;
- scripts, license, size and URL findings.

Any `block` finding or an unrecognised license gives `quarantined`; otherwise the import is `disabled`. Nothing is ever
enabled by import. A quarantined skill must be reviewed and acknowledged before it can be enabled; findings that block on
policy grounds cannot be acknowledged at all, so the skill has to be forked and its instructions fixed. The audit is a review gate, not a security boundary: host policy, the permission broker and deterministic
factual checks still apply when a skill is used.

## Permissions

Skills may request permissions (for example through `allowed-tools`) but only host grants count; effective permissions
are requested AND granted. Catalogue: `candidate:read`, `job:read`, `proposal:write`, `web:fetch`, `github:read`,
`renderer`, `mcp:external`, `script:execute`. Imported skills default to `candidate:read` and `job:read`.
**`script:execute` is always denied** (`SCRIPT_EXECUTION_AVAILABLE = false`): no sandbox exists, so packaged scripts are
stored and displayed but never run.

## Selection

`selectSkills` is deterministic: BM25-style relevance against the request and operation, binding specificity
(application > profile > candidate > workflow > workspace), mandatory gates that cannot be excluded, force include and
exclude, and readable reasons shown in the run trace. `assembleSkillContext` puts the host policy first, then skills as
advisory blocks and references as untrusted data, within a context budget and with truncation reported.

## Lifecycle

1. Import or create (draft). 2. Test: deterministic checks plus an optional model evaluation (budget-checked, `unavailable`
if no provider). 3. Publish creates a new immutable version. 4. Enable, bind, pin a version. 5. `update-preview` and
`diff` compare an upstream update with the pinned version; accepting is a new version, never an overwrite.
6. Archive or fork. Forking an imported or built-in skill creates a user skill that keeps its origin reference.

## Shipped content

- **Built-in pack** (`packages/skills/builtin`, `PACK.json`): 27 original skills covering candidate and job research,
  matching, strategy, resume writing, independent reviews (HR, technical, completeness, factual, ATS-style), design,
  cover letters, screening answers, consistency, and skill authoring and evaluation. Located at run time through
  `SKILLS_BUILTIN_ROOT` when the code is bundled or relocated.
- **ResumeSkills community pack**: 22 skill directories in the pinned snapshot (the tests compare the discovered count
  with the directories on disk instead of hardcoding it). MIT, imported disabled, audited, pinned. The snapshot is
  identified by the abbreviated commit `74ae19e`; the full 40-character SHA is not recorded anywhere in the repository
  (see KNOWN_ISSUES). Attribution: `licenses/THIRD_PARTY_NOTICES.md`.

## Tests

`packages/skills/src/*.test.ts` (format, audit, loaders, archive and GitHub readers, runtime selection, upstream
snapshot), `packages/services/src/skills.test.ts`, `skill-ai.test.ts`, `workflows.test.ts`.
