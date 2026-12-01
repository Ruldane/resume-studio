# Next steps

Proposed order. Each item names the acceptance scenario or issue it closes.

## Before first real use (small, high value)

1. Run `docker compose --profile app up --build` on a clean machine and in CI; fix anything it finds (A01).
2. Resolve the full 40-character ResumeSkills SHA, store it, and make the pin check compare it (A10, KNOWN_ISSUES).
3. Exercise live providers with harmless synthetic input: OpenAI, Gemini, OpenRouter, Ollama, and GLM once the Z.AI
   account has balance. Record results in ADR-0007 and FEATURE_MATRIX (A07).
4. Connect a real external MCP client (for example Claude Desktop) to `/api/mcp` with a scoped token and a real MCP server
   (for example a GitHub server) through the client; record what works (A20, A21).
5. UI for what already has an API: workspace budget (daily/monthly caps and usage), candidate export, two-step
   deletion with the typed-name confirmation, and sign-in throttling feedback (F15, A23).

## Security follow-ups (see SECURITY_REVIEW.md)

6. Nonce-based CSP through middleware to drop `'unsafe-inline'` scripts (O1).
7. Pin provider and MCP-client connections to the validated address (undici dispatcher with a custom `lookup`) or route
   them through an egress proxy (O2).
8. Session management: list and revoke sessions, prune expired rows, password change and reset (O6, O7).
9. Shared rate-limit store when more than one web instance is run (O3).
10. Retention settings (originals, runs, artifacts) and an optional 30-day trash before permanent deletion (SPEC §18.1).

## Product

11. Reconstruction against real third-party CVs (scans excluded) with a measured similarity score and a fixture set (A15).
12. Login-wall detection for job pages with a clear paste prompt (A04).
13. MCP tools for application questions and letters (propose-only), so an external agent can cover A20 completely.
14. Local stdio MCP bridge and a sandboxed skill script runner, only if a sandbox that can be defended exists (P1).
15. Calendar/CSV export of the tracker, interview prep polish, S3-compatible object storage behind `ObjectStorage`.
16. P2 career tools (offer comparison, salary negotiation, references) after the core gates above.

## Quality

17. Benchmark SPEC §18.3 targets on the reference machine and publish measured numbers.
18. Load test a large evidence vault and a multi-page CV.
19. Run the E2E suite and the accessibility pass in CI (the workflow has a manual `run_e2e` input) and keep
    `docs/TEST_REPORT.md` current.
20. Run the test suite against a real PostgreSQL service in CI (`TEST_DATABASE_URL`) in addition to PGlite.

## Planned with the user (start only on the user's go)

Agreed on 2026-11-30. Already built or in progress in the same session: application Advisor, market radar,
interview simulator (English/French), spoken career interview (local transcription).

21. **Simulated hiring committee.** Three reviewers (rushed HR screener, sceptical tech lead, hiring manager) read
    the full packet for one application, give verdicts and objections, then debate; show an attention heatmap over
    the paper preview. About 3-4 model calls per pass; budget-checked.
22. **Gap to real proof of work.** For each unsupported requirement, design a realistic weekend GitHub mini-project
    (plan, repository skeleton, done criteria). Watch the GitHub import; once commits exist the claim becomes
    confirmable and the resume proposes it. The skill is never invented.
23. **Employer story ledger.** Per employer, a one-page pre-interview brief of exactly what was sent (resume, letter
    and answer versions), plus alerts on contradictions across applications (dates, salary, motivation).
24. **Model and execution-mode switch.** Choose the model by working mode: built-in API (provider and model per task
    type: drafting, review, advisor, interview, cheap bulk work), external agent over MCP (Claude Code or Codex do the
    reasoning through Resume Studio MCP tools; the app makes no model calls and spends no API budget), or hybrid.
    Expose the advisor and the interview simulator as MCP tools too.
25. **Full MCP parity (100% of features over MCP).** Every feature usable from the UI must be usable from an MCP
    client (Claude Code, Codex), including resume tailoring, letters, answers, advisor, interview simulator, radar,
    evidence import and spoken interview. Proposed design: an "external agent" execution mode where every model step
    of a run (and every direct model call: copilot, career, advisor, interview) pauses as a typed model task
    (`list_model_tasks`, `get_model_task` returning the contract, schema and host-assembled context;
    `submit_model_output`) that the connected agent fulfils; the host applies exactly the same schema validation,
    claim/number guards, budget-free accounting and audit as for API output. Plus MCP tools for all non-model actions
    (candidates, evidence import, jobs, applications, documents, design, exports, packets, radar, sessions).
    Decision needed with the user: approvals, final export and "mark as applied" are UI-only today by design
    (SPEC A20/A25 safety rule); keep them UI-only or allow them over MCP behind an explicit per-token
    "approve" scope.
26. **Offer overview card (per application).** At the top of each application/offer: company name, job title,
    original posting link (clickable, opens the source URL; shown even when the posting was pasted), a short
    summary of the posting (role, scope, location/remote, contract, seniority; model-generated but grounded in the
    posting text, deterministic fallback = first lines/sections), and a **skills matrix**: every desired skill
    extracted from the posting (required vs nice-to-have), each marked *have — confirmed evidence* / *have —
    unconfirmed claim* / *missing*, with the evidence it relies on. From a missing or unconfirmed skill the user
    can **add the skill** (opens a prefilled claim/evidence form: the user states where and how they used it;
    created as a PROPOSED claim needing confirmation, never auto-confirmed) and then re-run matching. Links to
    item 22 (gap → proof-of-work) for skills the user really lacks. Must be exposed over MCP too (item 25).
    **User decision (2026-11-30): the MCP must be able to do everything the UI does**, including approving
    proposals, final export and marking an application as applied. Implement as: MCP tools call the same services
    as the UI routes (no parallel logic); privileged actions require an explicit per-token scope (e.g.
    `approve`, `export:final`, `applications:write`) that the user grants when creating the token; every
    deterministic gate still applies (exact content-hash binding, claim/number guards, preflight, sensitive-fact
    confirmation, answer limits); audit log records "via MCP token <label>". Sensitive personal facts (work
    authorization, salary, etc.) need an explicit `confirm` argument restating the fact. Still no automated
    submission to employers (the app never sends anything to them).
    **Progress (2026-12-01): candidates and profile are done over MCP** (full parity still pending): scopes
    `candidates:write` and `profile:write`; tools `create_candidate`, `update_candidate`, `get_profile`,
    `update_profile`, `add_profile_entry`, `update_profile_entry`, `delete_profile_entry`,
    `reorder_profile_entries`, `import_github_evidence`, `import_text_evidence`; tokens can cover all candidates
    (including future ones) and work in an empty workspace; audit rows say "via MCP token <label>". See
    `docs/adr/0010-candidate-profile-and-mcp-write-scopes.md`. Everything else in this item remains to do.
