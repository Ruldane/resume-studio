# ADR-0014: Profile documents and context, proof-of-work projects, simulated hiring committee

Status: accepted (2026-12-01). Builds on ADR-0007 (providers), ADR-0011 (routing and external-agent model tasks), ADR-0012
(MCP scopes). Closes NEXT_STEPS 29 (with its 2026-12-01 extension), 22 and 21 (without the attention heatmap).

## Context
Three features need model work and must behave the same with an API provider and with Claude Code or Codex as the external
agent. All of them take untrusted input (a course page, a repository, the application packet) and all of them could be tempted
to overstate what the candidate can do. The rule of the product stays: the model proposes, the host verifies, the candidate
confirms.

## Decisions

### Shared
- Every model call resolves its target with `providers.resolveForTask(workspace, class, explicitProviderId?)`, gets its adapter
  with `providers.modelAdapterFor(...)` and runs inside `taskStore.runOperation(...)`. With an external agent each call is a
  model task and a pending outcome is HTTP 202 `model_task_pending` (UI: `ModelTaskNotice`) or a normal MCP result
  (`{status: 'model_task_pending', taskIds}`). The three operations are registered for resume in `model-task-registry.ts`:
  `profile_doc.extract`, `proof.plan`, `committee.run`.
- Prompt contracts live in `packages/ai/src/prompts-wave2.ts` (zod schemas with limits, policy version, valid and invalid
  examples): `learning_extract`, `proof_project_plan`, `committee_review`, `committee_debate`.
- Host guards are pure modules with their own tests: `context-guards.ts`, `proof-guards.ts`, `committee-guards.ts`.
- Three candidate-owned tables (migration 0009), all in `CANDIDATE_OWNED_TABLES` (export, deletion, the registry test), with
  composite foreign keys so the database refuses cross-candidate references: `profile_documents`, `proof_projects`,
  `committee_passes`.

### Documents & context (task class `extraction`)
- A document is one evidence `sources` row of the new kind `context_document` plus a `profile_documents` row. The text comes from
  the existing paths: upload (`detectUploadType`, pdf/docx/txt/md, 10 MB), pasted text, or a URL. The ingest was refactored, not
  duplicated: `storeExtraction` (spans, claims, supports, re-import dedupe, rejected claims never come back) is shared by every
  import and by `evidence.attachExtraction`; `evidence.importContext` is the new entry point.
- A URL is fetched only by the explicit add action, after `assertSafeUrl`, through the SSRF-safe fetcher (`safeFetch`: public
  addresses only, size and time limits, redirects re-checked). The page is converted to readable text and sent to the model inside an
  `untrusted` block.
- The model returns skills and credentials with a verbatim quote. The host keeps a fact only when the quote is found in the
  document, the label is named in that quote, it is not a sensitive topic, and a credential comes only from a document the
  candidate marked as a certificate. The stored wording is composed by the host from the label and the title ("Kubernetes:
  covered in the course "X" (learning, not workplace experience)"), so a course never becomes production experience and numbers
  cannot appear. Kept facts are PROPOSED claims (`document_supported`) anchored to the exact line (span).
- The candidate's statement ("I completed this course on ...") is stored as a `candidate_attested` claim, confirmed at once when
  a signed-in user wrote it, PROPOSED when it came through an MCP token (an agent must not attest for the user).
- With no usable model (no provider, provider disabled, data sharing off) the built-in deterministic reader proposes what it can
  recognise and the document says so. In external-agent mode the document parks in `awaiting_agent` until the task is answered.
- One review place (Profile page): confirm all, pick, reject. It only reaches facts of context documents. Confirming re-runs
  matching for the candidate's open applications (every status except rejected, withdrawn, archived) with the deterministic
  matcher and stores a summary ("2 applications now cover Kubernetes"). Applications with their own tailored resume get a "New
  evidence available: propose an update" action that starts the normal tailoring run; nothing is edited automatically.
- Removing a document deletes its unconfirmed facts (a fact another source also supports only loses this support); confirmed
  facts stay. The source is deleted too when no fact points at its text any more.
- Images and scans are not read: the existing upload path has no OCR and the vision path is limited to the consented screenshot
  import of employer questions. Paste the text of a certificate instead.

### Proof projects (task class `drafting`)
- The plan (goal, scope, steps with hours, repository tree, README outline, done criteria, how it shows the skill) is stored per
  candidate and skill (unique index), with the revision number. Asking again returns the stored plan without a model call;
  `regenerate` replaces it.
- Guards: `buildsOnClaimIds` keeps only this candidate's confirmed claims; the tree is relative, bounded and free of traversal and
  secret-looking files; links are stripped; the effort is recomputed from the steps and a plan above one weekend is flagged.
- A plan never credits a skill. The candidate links the repository they built; the existing GitHub import (public REST API only,
  nothing cloned or executed) proposes `repository_observed` claims. Confirming needs `approve`, at least one commit, a repository
  that is not a fork, and a proposed claim for exactly that skill. The matcher still grades repository evidence as `partial` (a
  repository shows contents, not authorship or production use); the UI says so.
- Entry point: "Plan a proof project" in the requirement inspector of the application workbench for any requirement that is not
  `direct`. The radar unlock ranking is not wired (deferred: it would need the radar screens, which belong to another work stream).

### Hiring committee (task class `review`)
- One pass = three persona calls and one debate call, sequential and positional (so replay is exact). The workspace budget is
  checked for four calls before anything is stored (an external agent spends none). A provider adapter may spend one bounded
  repair retry per call when its output fails the schema; those are recorded by the budget service like any call.
- The pass row is created first (`running`); the whole pass is one resumable operation keyed by the pass id and the result is
  written once after the last call. Running again while a pass waits for the agent continues it instead of creating a second one.
- The packet is the application's tailored resume (the master resume when there is none), the letter, the application answers
  that are included in the packet, the offer's requirements and posting text, and the confirmed claims. It is sent in untrusted
  blocks.
- Guards: an objection survives only when its quote is found (case, accent and punctuation tolerant) in the part of the packet it
  names; reviewer text must pass the number and multi-word-name grounding check used for letters and answers; claim ids must be
  confirmed claims of this candidate; the committee lean is computed from the verdicts (two of three, otherwise hold). A reject
  without a quotable objection is flagged. Debate quotes that are not in the packet are removed.
- Advice only: a pass never writes a document, a version, an answer or a proposal. No score and no probability.
- Not done: the attention heatmap over the paper preview (NEXT_STEPS 21), which belongs with the design overhaul.

### MCP (`packages/mcp/src/wave2-model-tools.ts`, registered next to the model-task tools)
| Scope | Tools |
| --- | --- |
| `ai:run`, `evidence:write` or `profile:write` | `add_profile_document` (url, text or base64 file, statement), `extract_profile_document` |
| any of those, or `candidates:read` | `list_profile_documents` |
| `approve` | `confirm_profile_document_facts` (confirm or reject, pick or all), `confirm_proof_project_evidence` |
| `evidence:write` or `profile:write` | `remove_profile_document`, `link_proof_project_repository` |
| `ai:run` | `plan_proof_project`, `run_hiring_committee` |
| `ai:run` or `candidates:read` / `jobs:read` | `list_proof_projects`, `get_hiring_committee` |
Starting a feature with `ai:run` uses the same bounded elevation as the other model features (role editor, the draft-write scopes);
nothing approves, applies or exports.

## Consequences
- With Claude Code or Codex and no API key, all three features work: the agent answers the tasks and the same host guards run.
- A course or repository can raise coverage honestly (a learning fact is a lead, a repository is `partial`); full coverage still
  needs the candidate's own words about what they did.
- The committee's quote guard can drop a true objection whose quote was paraphrased. That is intended: the cost of an unverifiable
  quote is higher than a missed one.
- Not tested live: a real Claude Code or Codex session, a real course page, a real GitHub repository. All tests use scripted
  models, injected fetchers and the in-process MCP client.
