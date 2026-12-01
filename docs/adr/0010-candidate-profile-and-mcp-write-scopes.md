# ADR-0010: Candidate profile page, evidence mirroring and MCP write scopes

Status: accepted (2026-12-01).

## Context
A candidate had no place to state their own career data directly: facts came only from imported documents, repositories
or interviews. Separately, the MCP server could not be used before a candidate or application existed, and it could not
write anything except pending document proposals.

## Decision

### Storage: one typed jsonb document per candidate
Table `candidate_self_profiles` (`candidate_id` unique, composite FK `(candidate_id, workspace_id)` to `candidates` with
cascade, `data jsonb`, `revision`). The document (`ProfileDocument` in `packages/domain/src/profile.ts`) holds header
extras (location, about), links, experience, education, skills, certifications, projects and languages. Every entry has a
stable uuid. Why jsonb and not one table per section: the profile is always read and written as a whole, ordering is
part of the data, sections change shape often, and a single revision gives one If-Match value for the UI, the REST routes
and MCP. Zod validates every write and every read (stored data that no longer validates reads as empty instead of
breaking the page). The display name and headline stay on `candidates` (they already drive every other screen); the
profile `header` op writes them through, plus `contact.fullName` and `contact.location`.

The table is registered in `CANDIDATE_OWNED_TABLES` (export, deletion count, `privacy.test.ts` guard).

### One write path
`services.profile.apply(actor, candidateId, { revision, ops })` where an op is `header | upsert | patch | delete |
reorder`. UI routes (`PATCH /api/v1/candidates/{id}/profile` with `If-Match`, plus entry-level routes) and MCP tools call
it; nothing else writes the document. Revision 0 means "never saved". A stale revision is a 409 `stale_revision`; the
whole call is atomic (document, claims and audit in one transaction).

### Mirroring into evidence
After each write the service diffs the facts derived from the document (`profile-facts.ts`, pure) against stored claims:
- One `manual_entry` source "Profile (self-declared)" per candidate. Its single snapshot is the rendered profile text;
  there is one span per entry (`source_spans.path` = entry id). The snapshot is replaced on change (history lives in claim
  revisions and the audit log, not in stacked snapshots).
- One claim per fact (`held_title`, `employed_at`, `responsible_for` per bullet, `used_skill`, `earned_degree`,
  `holds_certification`, `worked_on_project`, `speaks_language`), `confirmed` + `candidate_attested`, because the user
  wrote it (the same status the existing manual claim flow uses). Identity is a stable fact key
  (`value.profileFactKey`); ownership is `value.origin = 'profile'`. Editing updates the same claim in place
  (revision + 1); a removed fact is retired as `superseded`; re-adding it revives the claim. Claims from any other source
  are never read or written by the sync.
- A claim the user rejected or disputed in the evidence review stays so until the statement itself changes.
- Not turned into claims: `about` (a summary can hold aspirations, which matching would read as proof), links (contact
  details) and the headline.
- Skill text is stored as typed. The taxonomy canonical name (when one matches) is added beside it in the claim value and
  as a hint in the UI; matching already finds aliases in the claim text.
- Entity keys are per entry (`exp:p-<id>`, `skill:p-<id>`, ...), so a CV import and the profile can list the same job
  twice without a false date conflict. Deduplication across sources is a known limitation.

### MCP
- Token: new column `mcp_tokens.all_candidates`. The explicit choice "All candidates in this workspace, including ones
  created later" gives the actor `candidateScope = null` and works in an empty workspace. The rule "at least one candidate"
  now applies only when that choice is not made.
- Scopes `candidates:write` (create candidate, update basics) and `profile:write` (profile read/write, evidence imports).
- Services decide, not tools: `requireWriteOrScope(actor, scope)` lets a token write only when it holds the scope, while
  the token actor keeps the read-only role everywhere else. `create_candidate` refuses tokens with a fixed candidate list
  (the new candidate would be unreachable); all-candidates tokens can create.
- Audit: `Actor.label` (the token label) is added as `meta.via = "MCP token <label>"` to every audit row of that actor.
- Tools: `create_candidate`, `update_candidate`, `get_profile` (also with `candidates:read`), `update_profile`,
  `add_profile_entry`, `update_profile_entry`, `delete_profile_entry`, `reorder_profile_entries`,
  `import_github_evidence`, `import_text_evidence`. Imports create PROPOSED claims only.

## Consequences and risks
- A token with `profile:write` can assert confirmed facts about the candidate without a human reviewing each one. This is
  the requested behavior (the profile is the candidate's statement). The scope is labeled "Changes data" in the token UI,
  tool descriptions tell agents to write only facts the candidate stated, and every write is audited with the token label.
  Approvals, final export and "mark as applied" remain UI-only.
- The profile page never fetches anything by itself: GitHub import runs only from an explicit click and reads one public
  repository at a time (the existing evidence importer); LinkedIn uses the existing paste/export import.
