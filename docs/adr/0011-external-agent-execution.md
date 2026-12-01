# ADR-0011: AI routing and external-agent execution (model tasks)

Status: accepted (2026-12-01). Extends ADR-0007 (provider adapters), ADR-0008 (MCP) and ADR-0009 (budgets). Completes the
model part of NEXT_STEPS items 24 and 25.

## Context
Users with Claude Code or Codex already pay for a capable agent, but every Resume Studio model feature needed a provider API key
and spent the workspace API budget. External-agent output must stay untrusted, exactly like provider output. It goes through the
same schemas, claim and number guards, proposals bound to content hashes, and audit.

## Decision

### Routing
- `workspaces.settings.modelRouting = { mode, classes }`.
  - `mode` is `api`, `external_agent` or `hybrid`.
  - `classes` has a target for each class: `drafting`, `review`, `advisor`, `interview`, `extraction` and `bulk`. A target is `default`, `external_agent` or a provider id.
  - The routing is read by any member and changed by the owner only, through a locked update with audit `model_routing.update`.
  - The settings page is Settings > AI routing.
- `decideRoute(routing, class, explicitProviderId)` is the only rule:
  - `external_agent` mode always routes to the agent.
  - Otherwise an explicit provider id wins.
  - Otherwise the class target applies. A class `external_agent` target counts in hybrid mode only.
  - Otherwise the default provider is used.
- `providers.resolveForTask(ws, class, explicit?)` returns `{kind:'api', …}` or `{kind:'external_agent'}`.
  - `providers.modelAdapterFor(target, opts)` returns an adapter with the same interface for both.
  - The API adapter is wrapped with `budget.assertAvailable` before each call and `budget.record` after it. Callers that account for usage themselves pass `accounting: 'caller'`; the run engine does.
  - Every model call site uses these two helpers: runs, review readiness, copilot letters and answers, career, advisor, interview simulator, spoken-interview extraction, question import, skill evaluation and the skill builder.

### Model tasks
- Table `model_tasks` (migration 0008):
  - It is candidate-owned, so it is in `CANDIDATE_OWNED_TABLES`. It is included in export and deleted by cascade.
  - Workspace-level work (skills) has a null candidate.
  - A task expires 24 h after creation.
  - A partial unique index on `(workspace_id, operation_key, call_index)` covers open rows and prevents duplicate tasks.
- The `ExternalAgentAdapter` implements `ModelAdapter`. `generateStructured` and `generateText` call `store.call()`:
  - If no task exists, it inserts one and throws `model_task_pending` (HTTP 202 `{status, taskIds, message}`).
  - If the task is still pending, it throws the same error again.
  - If an output was submitted, it re-validates the output with the real zod schema and returns it.
- An `AsyncLocalStorage` operation context gives each model call a position: a stable operation key plus a call index.
  - Re-running the operation replays the answered calls in order and stops at the next unanswered one.
  - If the request hash of a replayed call differs from the answered one, this "drift" is recorded once (`model_task.drift`) and the answer is still accepted. The schema and host guards still apply.
  - An operation that completes, or fails with a non-pending error, settles its tasks (`settled_at` plus `outcome`). Repeating the same request later starts fresh.
  - `keepResult` stores a bounded final result for features that persist nothing themselves (question import, skill builder, skill evaluation) so the screen can show it.
- Replay safety: every side effect happens after the model calls, or is idempotent.
  - The advisor stores the user message outside the operation. The reply operation is keyed by that message id and refuses to reply twice.
  - In the interview simulator, start, answer, next question and end are separate operations. Each persists exactly once.
  - Spoken-interview extraction parks the session in `awaiting_agent`.
  - Skill evaluation reports `unavailable` (never `passed`) while it waits.
- Run engine:
  - A model step that hits a pending task moves to `awaiting_model`, and the run does too.
  - A single `model.waiting` event is written and the queue task completes.
  - This is not a failure: no retry is spent and the lease is released.
  - `continueAfterModelTask` moves the step back to `running` and the run back to `queued`, and enqueues it again.
  - Cancelling the run cancels its open tasks.
  - Cancelling the task, or 5 invalid outputs, fails the run with `model_task_cancelled`.
- Submit (`modelTasks.submit`):
  - Allowed for writers, or for tokens with `model:work`, within the token's candidate scope. A task outside that scope is reported as `not_found`.
  - JSON output is validated with the contract's zod schema (matching version), or with the stored JSON Schema.
  - Validation errors are precise (`path`, `message`) and give `attemptsLeft`. At most 5 attempts are allowed.
  - A valid output resumes the origin as its original actor, re-validated: a user must still be a member, and a token must not be revoked or expired.
  - The resume either re-runs a registered operation (`model-task-registry.ts`) or re-queues the run. It returns the result, the next pending task, or `run_resumed`.
- Budget: an external task spends no API budget. When its output is consumed, it is recorded as `model.usage` with `source: 'external_agent'` and `calls: 1`.
  - `budget.usage` excludes these calls from the caps and reports them separately as `externalAgent`.

### MCP
- `model:work`:
  - `list_model_tasks`, `get_model_task` (with explicit agent instructions, system prompt, prompt, output schema and images), `submit_model_output` and `cancel_model_task`.
  - Also `get_model_routing`, `get_run_status`, `get_advisor_conversation` and `get_interview_session`. These four are also available with `ai:run`.
- `ai:run`:
  - `start_tailoring`, `run_review`, `ask_advisor`, `draft_cover_letter` and `draft_application_answers`.
  - `start_interview_session`, `answer_interview_question`, `next_interview_question` and `end_interview_session`.
  - `extract_spoken_interview_facts`, `draft_interview_prep`, `draft_follow_up`, `extract_questions_from_screenshot` and `build_skill_with_ai`.
  - A pending outcome is a normal result: `{status:'model_task_pending', taskIds, next}`.
- MCP tokens always carry the viewer role. A feature started with `ai:run` therefore runs with the role `editor` and the implied scopes `applications:write`, `documents:write` and `proposals:write`, plus `evidence:write` for extraction and `skills:write` for the skill builder.
  - These cover only the feature's own draft writes.
  - The candidate scope is unchanged.
  - Nothing approves, applies, exports a final artifact or sends anything.

## Consequences
- With a Claude Code or Codex subscription, a workspace can run every model feature without a provider key and spends no API budget.
- Output quality depends on the agent; the host guards are the same.
- Waiting work is visible everywhere:
  - The reusable `ModelTaskNotice` component polls `/api/v1/model-tasks/progress` and follows the operation to its next task.
  - The run timeline shows "Waiting for your external agent".
  - Settings > AI routing lists the pending tasks with purpose, age and a cancel button.
- If a user starts the same feature again after it settled, the agent has to answer it again. This is intended, because inputs may have changed.
- Not tested: a real Claude Code or Codex session over MCP. All tests use the official SDK client in process with synthetic outputs.
