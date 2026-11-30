# ADR-0006: Versioned skills registry on portable SKILL.md packages

Status: accepted (M3, extended in M6). Operational details are in `docs/SKILLS_REGISTRY.md`.

## Decision
- Skills are Agent Skills packages (`SKILL.md` with YAML frontmatter, optional `references/`, `tests/`, scripts). The app
  stores them in the database as immutable, content-hashed versions, so the only on-disk dependency at run time is the
  shipped built-in pack.
- Origins: `builtin` (27 original skills in `packages/skills/builtin`), `imported` (Markdown, ZIP, GitHub at a pinned
  commit, the curated community pack) and `user` (created in the app).
- Imports are audited (policy conflicts such as fabrication or hidden keywords, prompt injection, exfiltration, scripts,
  license, size) and arrive `disabled` or `quarantined`. Enabling, pinning and permission grants are explicit user acts.
- Selection is deterministic (relevance, binding specificity application > profile > candidate > workflow > workspace,
  mandatory gates, force include and exclude) and every run records the exact skill versions it used.
- Skill text is advisory input inside an untrusted block. The host policy, the permission broker and the deterministic
  checks cannot be overridden by a skill. `script:execute` is always denied.

## Consequences
- Updating a skill never changes a finished run, so earlier runs stay reproducible.
- The audit is a review aid, not a security boundary.
- The community pack is recorded by a 7-character commit prefix only (known issue).
