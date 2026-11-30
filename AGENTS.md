# Instructions for coding agents — Resume Studio

Read `SPEC.md` in full. It is the canonical product, UI, architecture and acceptance specification. Implement incrementally in the order of §20, with each milestone runnable and tested. All application UI, copy, prompts, skill instructions and generated documents are English.

## Non-negotiable engineering rules

- Build the actual application, not just a mockup or chat wrapper. Use explicitly labeled synthetic demo data only. All real actions use real persisted data and validated results.
- Keep the original Editorial Intelligence Desk design (§3), including the source-thread inspector, review tray, document workbench and distinct letter/questions tabs. Do not use an unmodified generic dashboard template.
- Never fabricate experience, achievements, metrics, titles, credentials, motivations or work authorization. Preserve meaningful resume depth. Keep evidence, candidate scope, approval and deterministic checks outside model control.
- Never run imported scripts automatically; treat job pages, repositories, skills, tools and model outputs as untrusted. Protect secrets and candidate data. No automated employer submission.
- Use portable `SKILL.md` packages and versioned skill registry. Audit and pin the ResumeSkills pack before enabling. Skills must be installable and editable through the app, not only the development environment.
- Support multiple candidates and multiple career lenses per candidate without cross-candidate data leakage. AI provider and MCP integrations are independent; external agents can propose drafts without a built-in LLM key.
- Cover letter and application-answer copilot is a P0 feature, not postponed until optional expansion. Enforce answer limits and confirmation for sensitive/material personal facts.
- Do not force a one-page CV, invent ATS pass probability, or claim compatibility without testing. Validate actual artifacts and exact approved versions.
- Keep domain schemas, services, provider/tool adapters, renderer and UI decoupled; use migrations and typed contracts. Do not hardcode secrets or unstable model IDs.

## Execution protocol

1. Inspect current repository and dependencies. If empty, start M0/M1. Create `docs/adr/` and `docs/IMPLEMENTATION_STATUS.md`, with scope IDs and acceptance IDs from SPEC. Record verified versions and real integration limitations.
2. Run bounded upstream/renderer/provider spikes per M0. Choose and document architecture decisions. Do not need real API credentials for deterministic foundation or demo fixtures.
3. Implement vertical slices in milestone order. Add unit/integration/E2E tests for each slice. Keep auth and ownership checks from the first slice. Use feature flags for unfinished features; no dead UI implying functionality.
4. After each milestone run relevant lint, typecheck, tests, build and smoke checks; report exact commands and results, not guesses. Capture frontend screenshots and verify keyboard/mobile flows. Update implementation status with completed, failed and deferred items.
5. If an existing codebase conflicts with SPEC, preserve working code where reasonable, document decision and use adapters rather than unnecessary rewrites. Ask only when a genuinely irreversible or external decision is needed; otherwise follow documented defaults.
6. Do not mark feature complete solely because UI exists or mocks pass. Identify live integrations not tested due to missing credentials. Never expose user keys in tests or logs. Do not weaken gates to make tests pass.
7. Deliver README, `.env.example`, Docker Compose, migrations, seed, setup/deployment docs, license notices and a reliable test suite. Do not publish, deploy remotely, or send data to real employers without explicit user authorization.

## Start instruction

Implement M0 and M1 from `SPEC.md` first. Establish the architecture, runnable private/demo workspace, original frontend, candidate/profile model, real document editor, preview and deterministic export. Then progress to M2–M7 in sequence, maintaining the implementation-status document and acceptance matrix. Do not stop after generating another plan; produce running code and report actual outcomes. If the task spans multiple agent sessions, resume from the implementation-status document and inspect git diff/tests before continuing.
