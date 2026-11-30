# @resume-studio/skills

Agent Skills runtime for Resume Studio (SPEC §9): parsing, validation, safe import, audit, permissions,
discovery/selection and context assembly. It never executes skill scripts and never shells out.

| Module | Purpose |
|---|---|
| `parse.ts` | `parseSkillMd` — strict YAML frontmatter (mapping only, no duplicate keys or aliases, 16 KiB cap) + body |
| `validate.ts` | `validateSkill` — Agent Skills spec rules (name format and directory match, description ≤ 1024, compatibility ≤ 500, metadata string map, unknown keys as warnings) plus host size caps |
| `package.ts` | `buildSkillPackage`, `classifySkillFile`, `contentHash` (sha256 over sorted path/sha256 pairs) |
| `loaders.ts` | `discoverSkillsInTree` (canonical directories, duplicate and vendor-mirror dedupe, pack license), `readDirectoryTree`, `loadSkillFromDirectory` (rejects symlinks and paths outside the root), `loadSkillsFromZip`, `loadSkillFromMarkdown`, `loadBuiltinSkills` |
| `github.ts` | `fetchGithubRepoSnapshot` — resolves a ref to a commit SHA, downloads that commit's tarball (injectable fetch, GitHub hosts only, token never forwarded), and reads it with a bounded ustar/pax reader that rejects links |
| `audit.ts` | `auditSkill`, `decideImportStatus` — policy conflicts (fabrication, estimated metrics, exaggeration, hidden keywords, forced one page, protected characteristics), prompt injection and exfiltration, scripts, license, size and URL findings |
| `permissions.ts` | Host permission catalogue, `mapAllowedToolsToRequests` (a hint only), `effectivePermissions` (requested ∩ granted; `script:execute` always denied) |
| `select.ts` | `selectSkills` — deterministic BM25-style relevance, binding specificity (application > profile > candidate > workflow > workspace), mandatory gates, force include/exclude, readable reasons |
| `assemble.ts` | `assembleSkillContext` — host policy line, advisory skill blocks, references as untrusted data, budget and truncation reporting |
| `import-preview.ts` | `previewImport` — what the Skill Manager shows before a user selects skills |

ZIP reading and path safety live in `@resume-studio/security` (`archive.ts`: `readZipSafely`, `safeRelativePath`).

## Import rules

- Imports never enable a skill. Any `block` finding or an unrecognised license gives `quarantined`; otherwise
  the status is `disabled`. Enabling is a separate user action, and scripts cannot be enabled in this release.
- The audit scans `SKILL.md`, references and other text files. It skips `tests/` because those files are fixtures that
  hold adversarial inputs on purpose. Negated phrasing ("do not invent metrics") is not flagged. Rubrics, tables and
  invalid-example commentary are reported as `warn`, not `block`.
- The audit is a review gate, not a security boundary: host policy, the permission broker and the factual checks
  still apply at run time.

## Tests

```
pnpm vitest run packages/skills
npx tsc -p packages/skills/tsconfig.json
```

The upstream test loads the pinned ResumeSkills fixture from `packages/test-fixtures/upstream/resumeskills-74ae19e`
and compares the discovered skill count with the directories on disk, so no count is hardcoded.
