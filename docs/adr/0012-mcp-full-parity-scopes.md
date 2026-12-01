# ADR-0012: MCP parity for every non-model action, explicit approval and final-output scopes

Status: accepted (2026-12-01). Extends ADR-0008 and ADR-0010.

## Context
ADR-0008 made approval, final export and "mark as applied" UI-only. The user decided that an external agent (Claude Code,
Codex) must be able to do everything the UI does, as long as each privileged action is an explicit, separately granted, audited
capability. Model features (tailoring, advisor, letters, answers, interview, extraction) are separate work (external-agent model
tasks) and are not covered here.

## Decision
- **Same services, no parallel logic.** Each tool calls the service method the UI route calls (jobs, evidence, documents, copilot,
  radar, voice, privacy, skills, design). Validation, revisions, candidate scope, gates and errors are the services'. Tools live in
  `packages/mcp/src/{application,evidence,document,answer,radar,voice,privacy,skill}-tools.ts`, aggregated by `studio-tools.ts`.
- **Scopes, enforced in the services.** New scopes: `workspace:read`, `applications:write`, `evidence:write`, `documents:write`,
  `radar:write`, `skills:write`, `approve`, `export:final`, `privacy`. The token actor keeps the read-only role; services use
  `requireWriteOrScope`, `requireWriteOrAnyScope` (a radar import creates a job, so job creation accepts `applications:write` or
  `radar:write`) and `requireUserOrScope` (approvals and privacy: users by role, tokens by scope, the system actor for seeding).
  A tool is hidden from a token without its scope, and the service refuses the call anyway. The token form groups scopes as Read
  only, Changes data, Approvals and final output, Privacy (`scopeGroup`, `MCP_SCOPE_GROUP_LABELS`); the all-candidates choice is kept.
- **`approve`** covers: resolving proposals, approving documents, confirming/rejecting claims and conflicts, confirming and approving
  answers, re-confirming letter context, saving to the answer bank, confirming a requirement absence, marking an application as
  applied, and enabling/disabling/pinning/acknowledging skills. `confirm_answer` additionally requires `confirm` to restate the exact
  current answer (a different text is refused), and `save_answer` leaves sensitive facts as `needs_confirmation`.
- **`export:final`** covers final document export (`documents.export` with `final: true` requires it for tokens), the packet build, the
  combined PDF and reading final files and packets. The service gates are unchanged: exact approved hash, passing render check, packet
  preflight.
- **`privacy`**: candidate export (JSON or ZIP) and the two-step deletion (dry run with a 15-minute single-use token, then the exact
  display name). Demo candidates cannot be deleted. Exports are cached per token for 10 minutes so they can be read in chunks.
- **Files**: base64 in the tool result; above 1.5 MB (or with `offset`) in chunks of at most 750 KB. There is no download URL because
  the REST download route is session-authenticated; a signed URL would add a new credential surface.
- **Job postings are workspace data**, but a token limited to some candidates may only reach a job linked to one of them (application or
  radar set) or a job linked to nobody yet (`visibleJobIds` in `jobs.ts`).
- **Applied**: `mark_application_applied` needs `approve` and `confirm: true`; `set_application_status` still refuses `applied`. Nothing
  is sent to an employer.
- Budget and usage are read only (the owner changes caps in the app). Workflows are listed only (versions drive model runs).

## Risks
A token holding `approve`, `export:final` and `documents:write` can write, approve and export without a human step. This is the
requested behavior; the scopes are labelled "Acts as you" in the token form, tool descriptions tell agents to act only on an explicit
user request, direct edits (`save_document_draft`) are not checked against evidence (same as typing in the editor), and every call is
audited with `via = "MCP token <label>"`. A token can resolve proposals it made itself; use separate tokens to keep proposing and
approving apart.

## Not done
Audio upload and spoken-interview extraction, ZIP skill import, workflow editing, deleting applications (the app has no such action),
changing the budget, and any real MCP desktop client test. Model-feature tools belong to the model-task work.
