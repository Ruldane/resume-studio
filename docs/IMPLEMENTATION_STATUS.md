# Implementation status

Last updated at the end of milestone M7 (hardening and delivery docs). Scope IDs F01-F16 and acceptance IDs A01-A25
come from SPEC §1.2 and §19.2. "Done" means implemented and covered by an automated test that exists in the repository;
it does not mean verified against a live third party unless the row says so. Browser-level evidence (Playwright,
screenshots, accessibility) is produced by the QA track and lives in `docs/TEST_REPORT.md` and `docs/DESIGN_SYSTEM.md`;
this file does not restate it.

## Verified commands (M7, 2026-11-30, Windows 11, Node 24.11.1, pnpm 12.18.0)

| Command | Result |
|---|---|
| `npx vitest run` | 72 files passed, 1 skipped (live provider smoke); 984 tests passed, 4 skipped, 0 failed; 45 s |
| `npx tsc --noEmit` in `packages/services`, `packages/security`, `apps/web`, `apps/worker` | no errors (also `packages/domain`, `packages/db`) |
| `npx biome check .` | **not clean**: 18 errors remain, all in files owned by the QA/UI track (`apps/web/e2e/**` format and probe scripts, four `apps/web/src/ui/**` files). Everything this milestone touched passes; `apps/web/next.config.ts` and `packages/renderer/src/reconstruct.ts` had one style error each and were fixed |
| `next build` inside `docker build` | passed (run before the final `setupOwner` lock change and doc edits; `tsc` for `apps/web` passes after it; the build was not repeated on the host to avoid disturbing the running dev/E2E server) |
| `docker build -f infra/Dockerfile --target runtime -t resume-studio:local .` | passed, image 852 MB (about 3 minutes cold) |
| Image smoke test (throwaway Postgres 17.6 on a private Docker network, `docker run`) | `pnpm db:migrate` and `pnpm seed:demo` applied as the non-root `node` user; `GET /api/v1/health` 200; demo login; Debian Chromium 156 rendered the 2-page demo resume to PDF with token recall 1.0 and no overflow in 0.9 s (single warm sample, not a benchmark) |
| `pg_dump --format=custom` and `pg_restore` into a second database (restore drill, same Postgres 17) | table row counts and migration count identical |
| `pnpm audit --prod` | no known vulnerabilities |
| `node scripts/generate-third-party-notices.mjs` | 306 production packages, 247 licenses read, 59 platform-specific optional packages not installed on this machine |

Not run: the documented `docker compose --profile app up --build` (the host already runs a Compose project named
`resume-studio` with a database on 5433 that was left untouched; the same steps were exercised with `docker run`),
`scripts/backup.sh` / `scripts/restore.sh` end to end (syntax-checked with `bash -n`; the underlying `pg_dump` /
`pg_restore` commands were run by hand), the GitHub Actions workflow (never executed on GitHub), the E2E suite (QA track).

## Milestones

| Milestone | Status | Notes |
|---|---|---|
| M0 spikes and decisions | Done (decisions only) | Outcomes are recorded in `docs/adr/`. The spike comparison data (upstream renderer evaluation) was not preserved as a document; the ADRs state what was chosen, not the measurements behind it. |
| M1 foundation, editor, preview, exports | Done | Monorepo, migrations, auth, document model, Ledger/Fieldnotes templates, PDF/DOCX/Markdown/JSON export with verification |
| M2 evidence and job intelligence | Done | Sources, claims, conflicts, GitHub read, job snapshots, matching |
| M3 providers, skills, harness | Done | Provider manager, skills registry, workflows, durable runs |
| M4 resume intelligence and review | Done | Tailoring, review, proposals, omission ledger |
| M5 copilot and external agents | Done | Letters, questions, tracker, MCP server and client |
| M6 full product | Done with limits | Design atelier, contact sheet, DAG builder, skill builder, extra providers; see KNOWN_ISSUES |
| M7 hardening and delivery | Done with limits | Items below |

### M7 items

| Item | Status | Evidence |
|---|---|---|
| Security audit | Done | [SECURITY_REVIEW.md](SECURITY_REVIEW.md): 10 findings fixed with tests, 9 open items listed |
| Candidate export | Done (service + API; no UI) | `packages/services/src/privacy.ts`, `privacy.test.ts`, `GET /api/v1/candidates/{id}/export[?format=zip]` |
| Candidate deletion | Done (service + API; no UI) | `privacy.ts`, `privacy.test.ts` (completeness check against the live schema, other candidate untouched, files removed, single-use token), `POST /candidates/{id}/deletion`, `DELETE /candidates/{id}` |
| Backup and restore | Done (scripts + drill) | `scripts/backup.sh`, `scripts/restore.sh`, DEPLOYMENT.md |
| Rate limits | Done | `PATH_LIMITS`, `ROUTE_LIMIT_POLICIES`; tests `http-guards.test.ts`, `rate-limit.test.ts`, `auth-limits.test.ts` |
| Cost controls | Done (service + API; no UI) | `budget.ts`, `budget.test.ts`, `runs.test.ts`; `GET/PUT /api/v1/budget` |
| Dockerfile, Compose, CI, `.env.example` | Done | `infra/Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml` (not yet run on GitHub), `.env.example` |
| License notices | Done with caveats | `licenses/THIRD_PARTY_NOTICES.md`; full ResumeSkills SHA not recorded (KNOWN_ISSUES) |
| Docs | Done | README, DEPLOYMENT, ADRs, SKILLS_REGISTRY, FEATURE_MATRIX, KNOWN_ISSUES, NEXT_STEPS |
| Accessibility, visual and performance pass | QA track | see `docs/TEST_REPORT.md`; §18.3 performance targets were not benchmarked here |

## Acceptance matrix (SPEC §19.2)

Evidence lists the test files that exercise the scenario. All of them use synthetic data and mocked providers unless
the note says otherwise.

| ID | Status | Evidence and notes |
|---|---|---|
| A01 | Partial | Image build, migrations, demo seed, health, demo login and PDF export verified in the built image (table above). `docker compose up` itself and the browser edit/export flow were not exercised by this author; see TEST_REPORT.md. |
| A02 | Done | `evidence.test.ts` (conflicts block confirmation, idempotent re-import, no duplicate facts), `evidence-extract.test.ts` |
| A03 | Done | `services.test.ts`, `evidence.test.ts`, `jobs.test.ts`, `packages/db/src/ownership.test.ts`, `mcp.test.ts`, `privacy.test.ts` (export contains no other candidate). Chat/UI-level isolation is not covered by an E2E test. |
| A04 | Partial | `jobs.test.ts`: URL import through an injected fetcher, immutable snapshots, new snapshot on change, private URLs blocked, error status refused. No dedicated login-wall detector: a page that returns 200 with a login form is stored as its readable text. Paste fallback exists. |
| A05 | Done | `intelligence/matching.test.ts`, `intelligence/index.test.ts` (no Kubernetes claim from Docker) |
| A06 | Done | `evidence.test.ts` GitHub block: claims are observed, not authorship assertions |
| A07 | Partial | Contract tests: `ai/adapter.test.ts`, `providers.test.ts`, `providers-extra.test.ts`. Live: Anthropic `claude-haiku-5-5` only (capability test, tailoring run, letter and question drafts on synthetic demo data). Z.AI key valid but the account has no balance (error 1113). OpenAI, Gemini, OpenRouter, Ollama were not live-tested. The live smoke file `ai/src/live.test.ts` is skipped without keys. |
| A08 | Done | `tailor.test.ts` (scripted model; omission ledger, no one-page forcing); also run live once with Anthropic on demo data |
| A09 | Done | `skills/audit.test.ts`, `services/skills.test.ts`, `skill-ai.test.ts` |
| A10 | Done | `skills.test.ts` (count compared with directories on disk, origin/license shown, imported disabled). Pinned by the 7-character SHA only (KNOWN_ISSUES). |
| A11 | Done | `skills.test.ts`, `skills/runtime.test.ts` (versions, pin, bindings, previous run reproducible) |
| A12 | Done | `workflows.test.ts`, `skills.test.ts` (cycle rejected, mandatory gate cannot be removed, gate bypass rejected) |
| A13 | Done | `runs.test.ts` ("durable execution"): simulated crash and lease expiry, no duplicate writes, durable user-wait. A real `kill -9` of the worker process was not scripted. `apps/worker/src/loop.test.ts` covers abort and error backoff. |
| A14 | Done | `services.test.ts` (accepted proposal applied atomically, stale revision refused), `documents/patch.test.ts`, `draft-ops.test.ts` |
| A15 | Partial | `renderer/templates.test.ts`, `html.test.ts`, `m6-documents.test.ts`. Reconstruction (`renderer/reconstruct.test.ts`) was validated only on PDFs produced by this renderer, so layout inference from real third-party CVs is unproven. |
| A16 | Partial | `renderer/templates.test.ts`, `exports.test.ts`, `render.test.ts`: text extractable, recall at or above 98% and critical fields on the fixtures, exact approved hash. No third-party ATS or parser was used; no ATS pass claim is made. |
| A17 | Done | `copilot.test.ts`, `intelligence/copilot.test.ts` (grounding); live letter on demo data with Anthropic |
| A18 | Done | `copilot.test.ts`, `intelligence/index.test.ts`, `answers.test.ts`; live question drafts with Anthropic |
| A19 | Done | `copilot.test.ts` (stale artifacts, consistency, packet blocked) |
| A20 | Partial | `mcp/mcp.test.ts` runs the official SDK client against the server in process: scoped token, proposals, draft render, revocation. No real external client (Claude Desktop or similar) has been connected. Proposals target documents; there is no MCP tool for application answers. |
| A21 | Partial | `mcp/mcp.test.ts`, `run-mcp.test.ts`, `mcp-connections.test.ts` against an in-process fake server through the official SDK; consent per call, write tools never auto-invoked. No real third-party MCP server (e.g. GitHub's) was connected. |
| A22 | Done | `mcp.test.ts`, `mcp-connections.test.ts`, `url-safety.test.ts` |
| A23 | Done (service/API) | `privacy.test.ts`: export, deletion of every candidate row and stored file, other candidate untouched, token scoped to the candidate revoked, audit metadata scrubbed. Backup retention limitation documented in DEPLOYMENT.md. No UI. |
| A24 | QA track | Not verified in this pass; see `docs/TEST_REPORT.md` |
| A25 | Done | `copilot.test.ts`, `m6-documents.test.ts` (exact approved versions, no private source ids in the ZIP, safe filenames, application stays unsubmitted) |

## Scope IDs

See [FEATURE_MATRIX.md](FEATURE_MATRIX.md) for F01-F16.

## Deferred or not implemented

Sandboxed local stdio MCP bridge and skill script execution (disabled by design), S3 storage driver, embeddings
and OCR, telemetry, calendar/CSV export, multi-user invitations, password reset, UI for budget/export/deletion, nonce-based
CSP, DNS-pinned provider connections. Details and reasons: [KNOWN_ISSUES.md](KNOWN_ISSUES.md), plan:
[NEXT_STEPS.md](NEXT_STEPS.md).

## Post-M7 additions: offer advisor, admin screens, GLM default endpoint

| Item | Status | Evidence |
|---|---|---|
| Offer advisor (Advisor tab in the application workbench) | Done (mock-model tested; no live provider run) | `packages/ai/src/prompts-advisor.ts` (`application_advice`), `packages/services/src/advisor.ts`, `advisor-context.ts`, `advisor.test.ts`; `GET/POST /api/v1/applications/{id}/advisor`; `apps/web/src/ui/advisor/advisor-panel.tsx` |
| Settings > Budget page (owner edit, usage meters) | Done | `apps/web/src/app/(studio)/settings/budget/`, uses `GET/PUT /api/v1/budget` |
| Candidate "Data and privacy" section (export JSON/ZIP, two-step deletion) | Done (UI over existing service/API) | `apps/web/src/app/(studio)/candidates/[id]/privacy-panel.tsx` |
| `zai_glm` default base URL (`https://api.z.ai/api/paas/v4`) | Done | `packages/ai/src/adapter.ts`, `adapter.test.ts`, `providers.test.ts` |

## Post-M7 addition: spoken career interview

| Item | Status | Evidence |
|---|---|---|
| Consent, capture (browser recording in parts, audio upload, typed/pasted transcript), segment editing | Done (UI and service; browser recording not verified in a real browser) | `packages/services/src/voice.ts`, `voice.test.ts`; `apps/web/src/ui/spoken/`; `/candidates/{id}/spoken` |
| Transcriber adapter (`none`, local-only OpenAI-compatible `http`, fake) | Done against fakes; no real Whisper server was run | `packages/ai/src/transcriber.ts`, `transcriber.test.ts`, `packages/security/src/url-safety.ts` (`isLocalNetworkAddress`) |
| Background transcription and extraction on the durable task queue | Done (the worker alternates run steps and voice tasks) | `voice.ts` (`voice.transcribe`, `voice.extract`), `apps/worker/src/main.ts` |
| Evidence: one `spoken_interview` source, one span per segment, proposed `candidate_attested` claims, sensitive-topic and grounding gates | Done (scripted model only; no live provider run) | `voice-extract.ts`, `voice-extract.test.ts`, `packages/ai/src/prompts-spoken.ts` |
| Privacy: candidate-owned tables registered, export (tables and audio files), deletion of audio objects and queued tasks | Done | `privacy.ts`, `privacy.test.ts`, `voice.test.ts` |
| Docs, `.env.example` (`TRANSCRIBER_*`), commented-out Compose `transcriber` service | Done | `docs/SPOKEN_INTERVIEW.md` |

## Post-M7 addition: candidate Profile page and MCP write scopes (2026-12-01)

Design and data model: `docs/adr/0010-candidate-profile-and-mcp-write-scopes.md`. Migration `0007_tricky_squadron_supreme`
(table `candidate_self_profiles`, column `mcp_tokens.all_candidates`; the SQL contains only these changes).

| Item | Status | Evidence |
|---|---|---|
| Structured profile per candidate (header, links, experience, education, skills, certifications, projects, languages): add, edit, delete, reorder, revision / If-Match | Done | `packages/domain/src/profile.ts`, `packages/services/src/profile.ts`, `profile.test.ts`; routes `/api/v1/candidates/{id}/profile[/{section}[/{entryId}]]` |
| Mirror into evidence: `manual_entry` source with one span per entry, confirmed `candidate_attested` claims, update/supersede on edit, retire on delete, other sources untouched | Done | `profile-facts.ts`, `profile.test.ts` (including a profile skill "LangChain" graded `direct` by `matchApplication`) |
| Profile page `/candidates/{id}/profile`, linked from the candidate header, candidate list, rail, mobile menu and command palette; new candidate lands on it; GitHub / LinkedIn import actions open the existing import panel (click only) | Done; browser smoke run by hand on 2026-12-01 (not a committed E2E test) | `apps/web/src/app/(studio)/candidates/[id]/profile/`, `evidence/import-dialog.tsx` |
| Privacy: table in `CANDIDATE_OWNED_TABLES`, export and deletion covered | Done | `privacy.ts`, `privacy.test.ts`, `profile.test.ts` |
| MCP tokens that cover all candidates (including future ones), usable in an empty workspace; token form defaults to it when no candidate exists | Done | `mcp-tokens.ts`, `token-manager.tsx`, `packages/mcp/src/profile-mcp.test.ts` |
| MCP scopes `candidates:write`, `profile:write`; tools `create_candidate`, `update_candidate`, `get_profile`, `update_profile`, `add_profile_entry`, `update_profile_entry`, `delete_profile_entry`, `reorder_profile_entries`, `import_github_evidence`, `import_text_evidence`; fixed-list tokens cannot create candidates; audit says "via MCP token <label>" | Done in process with the official SDK client; no real external client; GitHub import tool tested only for its rejection path (no network in tests) | `packages/mcp/src/profile-tools.ts`, `profile-mcp.test.ts` |

Browser smoke (local dev server on an empty file-backed PGlite database): empty workspace integrations page renders and the
token form defaults to "All candidates"; token created; `create_candidate` and `update_profile` over MCP; profile page
add/edit/delete, stale-revision banner and reload, GitHub import panel prefilled from the link, new candidate lands on its
profile, no horizontal overflow at 390 px, keyboard focus enters the edit form. Screenshots were not added to the repo.
