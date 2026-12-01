# Resume Studio

A self-hosted, evidence-led workbench for preparing job applications. It keeps a private vault of a candidate's own
sources (CV, LinkedIn text, notes, public GitHub repositories), extracts claims that the candidate confirms, analyses a
job posting, and helps produce a tailored resume, a cover letter and answers to application questions. Every statement
in an employer-facing document must trace to confirmed evidence; the app never invents experience and never submits
anything to an employer. All UI, prompts and generated documents are in English.

Specification: [`SPEC.md`](SPEC.md). Agent instructions: [`AGENTS.md`](AGENTS.md). Status and evidence:
[`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md).

## What is in the box

- Multiple candidates, each with several career profiles (lenses over the same facts); no data crosses candidates.
- Evidence vault with span-level provenance, conflict detection and review before anything is used.
- Job intake from a URL (SSRF-safe fetch) or pasted text, immutable snapshots, requirement matching with
  direct / partial / missing / unknown grades.
- Structured resume editor with history, AI proposals you accept or reject, an omission ledger, four templates, live
  paginated preview, and PDF / DOCX / Markdown / JSON export that is re-parsed and checked against the expected text.
- Persistent application copilot: cover letter, screening questions with enforced length limits and confirmation of
  sensitive facts, answer bank, consistency checks, submission packet (never sent for you).
- AI providers you configure yourself (OpenAI, Anthropic, Z.AI GLM, OpenAI-compatible, Ollama, Gemini, OpenRouter) and a
  skills registry of portable `SKILL.md` packages (27 built in, community packs importable, scripts never run).
- Durable workflow runs on a PostgreSQL queue with a worker; MCP server so an external agent can read authorized data and
  submit proposals without the app holding any model key; MCP client for external read tools.
- Candidate export, permanent deletion, workspace model-call budget, rate limits, encrypted credentials.

## Quick start with Docker Compose

Requires Docker with Compose v2.

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # paste into ENCRYPTION_KEY (and AUTH_SECRET)
docker compose --profile app up --build
```

Then open <http://127.0.0.1:3000>. The first start applies migrations and seeds a clearly labeled **synthetic demo
workspace** (fictional people and companies). On the sign-in page choose **Enter demo**; no paid key is needed, and
editing, previewing and exporting a resume work without any AI provider. For your own data open `/setup` and create the
owner account. The stack binds to 127.0.0.1 only.

Full deployment notes (TLS, backups, upgrades, remote use): [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Local development

```bash
pnpm install                          # Node >= 24.11, pnpm 12.18.0 (npm install -g pnpm@12.18.0)
docker compose up -d postgres         # PostgreSQL 17 on 127.0.0.1:5433
cp .env.example .env                  # set ENCRYPTION_KEY
pnpm db:migrate && pnpm seed:demo
pnpm dev                              # web on http://127.0.0.1:3000 plus the worker
```

| Command | What it does |
|---|---|
| `pnpm test` | Vitest: unit and integration tests on in-memory PGlite with mocked providers (no network, no keys) |
| `pnpm lint` / `pnpm typecheck` / `pnpm build` | Biome, TypeScript for every package, production build |
| `pnpm test:e2e` | Playwright against an already running server (see `apps/web/playwright.config.ts`) |
| `pnpm db:migrate` / `pnpm seed:demo` | apply migrations / seed the demo workspace (idempotent) |
| `node scripts/generate-third-party-notices.mjs` | regenerate `licenses/THIRD_PARTY_NOTICES.md` |
| `scripts/backup.sh`, `scripts/restore.sh` | database and object backups and restore into an empty target |

## Connecting an AI provider

Settings > AI providers. Choose the provider type, enter the model id you want (model ids are never hardcoded), the base
URL for compatible gateways and your API key. The key is encrypted at rest with `ENCRYPTION_KEY` and never displayed
again. Run the capability test, tick the data-sharing consent (nothing is sent to a provider without it) and set it as the
default. There is no automatic fallback to another provider. Local servers (Ollama and similar) need an administrator
allowlist entry in `ALLOW_LOCAL_PROVIDER_HOSTS`.

Verification status: only Anthropic (`claude-haiku-5-5`) has been exercised live. Z.AI accepted the key but the account
has no balance. OpenAI, Gemini, OpenRouter and Ollama are covered by mocked contract tests only.

## Connecting an external agent (MCP)

Settings > Integrations shows the endpoint (`<APP_BASE_URL>/api/mcp`, Streamable HTTP). Create a token with the scopes you
want and an expiry; copy it once. Choose either specific candidates or **All candidates in this workspace, including ones
created later** (the default in an empty workspace, so you can create a token before any candidate exists). Configure your MCP
client with the URL and `Authorization: Bearer <token>`. Revoking a token takes effect on its next call.

| Scope | Tools |
|---|---|
| `candidates:read` | `list_candidates`, `get_candidate_profile`, `search_career_evidence`, `get_profile` |
| `jobs:read` | `list_applications`, `get_application_context`, `get_offer_card` |
| `documents:read` | `list_documents`, `get_document`, `list_proposals`, `get_employer_ledger` |
| `proposals:write` | `propose_document_edit` (a **pending** proposal; you accept it in the app) |
| `render:draft` | `render_draft_preview` (watermarked draft) |
| `candidates:write` | `create_candidate` (all-candidates tokens only), `update_candidate` |
| `profile:write` | `get_profile`, `update_profile` (header and every section: add, update, delete, reorder in one atomic call), `add_profile_entry`, `update_profile_entry`, `delete_profile_entry`, `reorder_profile_entries`, `import_github_evidence`, `import_text_evidence`, `add_skill_for_requirement` |

### Everything the app does without a model, over MCP

Scopes are shown in the token form in four groups: **Read only**, **Changes data**, **Approvals and final output** and
**Privacy**. Read tools need only the read scopes; every other tool is hidden from a token that lacks its scope, and the
services re-check the scope themselves (`requireWriteOrScope`, `requireUserOrScope`). Candidate scope applies to everything.

| Scope (group) | Tools |
|---|---|
| `workspace:read` (read) | `get_budget_and_usage`, `list_skills`, `get_skill`, `list_skill_packs`, `get_skill_pack_audit`, `list_curated_skill_packs`, `list_workflows` |
| `jobs:read` (read) | `get_job`, `get_application` (with requirement matches), `get_application_tracker`, `list_questions`, `get_question`, `list_answer_revisions`, `list_saved_answers_for_question`, `get_packet_answers_text`, `get_letter_state`, `check_application_consistency`, `get_packet_preflight`, `list_packets`, `get_internal_checklist`, `list_radar_sets`, `get_radar_set`, `analyze_radar_set` |
| `candidates:read` (read) | `list_evidence_sources`, `get_evidence_source`, `list_claims` (any status), `get_claim`, `list_claim_conflicts`, `list_spoken_interviews`, `get_spoken_interview` |
| `documents:read` (read) | `get_document_content`, `list_document_versions`, `compare_document_versions`, `get_document_layout`, `get_omission_ledger`, `get_proposal`, `preview_proposal_acceptance`, `list_document_files`, `download_file` (drafts), `list_design_presets`, `preview_design` |
| `applications:write` (changes) | `import_job_posting` (text or SSRF-safe URL), `create_application`, `run_requirement_matching`, `set_application_status`, `add_requirement`, `update_requirement`, `delete_requirement`, `add_company_note`, `create_tailored_resume_copy`, `add_questions_from_text`, `add_question`, `update_question`, `delete_question`, `save_answer`, `use_saved_answer`, `create_letter`, `add_letter_fact` |
| `evidence:write` (changes) | `import_resume_file` (base64 PDF/DOCX/TXT/MD or LinkedIn export), `create_claim`, `edit_claim`, `create_spoken_interview` (`consent: true`), `submit_interview_transcript`, `edit_interview_segment`, `delete_interview_segment`, `create_claim_from_segment`, `save_interview_as_evidence`, `purge_interview_audio`, `delete_spoken_interview` |
| `documents:write` (changes) | `create_master_resume`, `save_document_draft`, `rename_document`, `save_document_version`, `restore_document_version`, `apply_document_design`, `save_design_preset`, `delete_design_preset` |
| `radar:write` (changes) | `create_radar_set`, `rename_radar_set`, `delete_radar_set`, `import_radar_postings`, `remove_radar_posting`, `create_application_from_radar_job` |
| `skills:write` (changes) | `preview_skill_import`, `import_skills` (nothing is enabled by import; scripts are never run), `create_skill`, `save_skill_draft`, `fork_skill`, `publish_skill` |
| `approve` (approvals) | `resolve_proposal`, `accept_all_proposal_operations`, `approve_document`, `decide_claim` (confirm, reject, dispute, reopen), `resolve_claim_conflict`, `confirm_answer` (restate the answer in `confirm`), `approve_answer`, `save_answer_to_bank`, `confirm_letter_context`, `mark_application_applied` (`confirm: true`), `enable_skill`, `disable_skill`, `acknowledge_skill_findings`, `pin_skill_version`, `set_skill_pack_enabled` |
| `export:final` (approvals) | `export_document_final`, `build_application_packet`, `download_packet`, `build_combined_pdf`, `download_file` (final files) |
| `privacy` (privacy) | `export_candidate_data`, `read_candidate_export`, `request_candidate_deletion` (dry run), `delete_candidate` (token and exact name) |

Files come back as base64; anything above 1.5 MB is read in chunks (`offset`, `length`, `nextOffset`). Final files, packets and
approvals use the same gates as the app: a stale proposal or revision is refused (409), a final export is refused unless the
exact current version is approved, and the packet is refused while anything is unapproved, stale or inconsistent. The agent can
mark an application as applied only to record that **you** applied (nothing is ever sent to an employer). Approve and
`export:final` let an agent act as you: grant them only to an agent you supervise. Tools that start model features are listed below.

Profile entries are the candidate's own statements: they are saved as confirmed, candidate-attested evidence, so give
`profile:write` only to an agent you trust to write facts you stated. Evidence imports create **proposed** claims that someone with
`approve` (or you, in the app) confirms. Writes use the same validation, revisions and audit as the app; audit rows record the
token label. Tested with the official SDK in process; no commercial MCP client has been connected yet.

### Model features through your own agent (external-agent mode)

Settings > AI routing chooses who does the model work: **API providers**, **External agent only** (Claude Code or Codex do
the reasoning through MCP; Resume Studio makes no provider call and spends no API budget) or **Hybrid** (per task class:
drafting, review, advisor, interview, extraction, bulk). In external-agent mode every model call becomes a **model task**
holding the exact system prompt, prompt and output schema a provider would get. The agent answers it and the app validates
the output like any provider answer (schemas, evidence and number guards, pending proposals only), then resumes the work.
Waiting screens say "Waiting for your external agent" and update on their own; pending tasks expire after 24 hours and are
listed (with cancel) in Settings > AI routing. See [ADR-0011](docs/adr/0011-external-agent-execution.md).

| Scope (group) | Tools |
|---|---|
| `model:work` (changes) | `list_model_tasks`, `get_model_task`, `submit_model_output` (strict validation, at most 5 attempts; returns the result, the next task or the resumed run), `cancel_model_task`, `get_model_routing`, `get_run_status`, `get_advisor_conversation`, `get_interview_session` |
| `ai:run` (changes) | `start_tailoring`, `run_review`, `ask_advisor`, `draft_cover_letter`, `draft_application_answers`, `start_interview_session`, `answer_interview_question`, `next_interview_question`, `end_interview_session`, `extract_spoken_interview_facts`, `draft_interview_prep`, `draft_follow_up`, `extract_questions_from_screenshot`, `build_skill_with_ai` |
| `ai:run`, `evidence:write` or `profile:write` (changes) | `add_profile_document`, `extract_profile_document`, `plan_proof_project`, `run_hiring_committee` |
| `approve` (approvals) | `confirm_profile_document_facts`, `confirm_proof_project_evidence` |

A typical loop with both scopes: `ask_advisor` returns `{status: "model_task_pending", taskIds}`, then `get_model_task`,
then `submit_model_output`, which returns the advisor reply. `model:work` prompts contain candidate data of the token's
candidates only. Results stay drafts and pending proposals.

### Documents & context, proof projects and the Jury

Three model features that work with an API provider and with Claude Code or Codex as the external agent (see
[ADR-0014](docs/adr/0014-profile-documents-proof-projects-committee.md)). Every output is untrusted and passes host guards;
none of them confirms, edits or sends anything by itself.

- **Documents & context** (Profile page): add a file (PDF, DOCX, TXT, MD), a link or pasted text, with an optional statement in your
  own words ("I completed this course on 14 March 2026"). A link is fetched only when you press Add, through the SSRF-safe fetcher;
  the page is untrusted text. The model (task class extraction) lists the skills the document names; each becomes a PROPOSED fact
  tied to the exact line of the document, worded by the host as learning ("covered in the course X", never workplace experience).
  Review all new facts in one place (confirm all, pick, reject). Confirming re-runs matching for every open application and shows
  what changed ("2 applications now cover Kubernetes"); tailored resumes get "New evidence available: propose an update", which
  starts the normal tailoring run. Removing a document deletes its unconfirmed facts only. Scans and photos are not read (no OCR):
  paste the text. MCP: `add_profile_document`, `list_profile_documents`, `confirm_profile_document_facts` (needs `approve`).
- **Proof projects** (requirement inspector, plans on the Profile page): for a requirement your evidence does not cover, "Plan a proof
  project" designs a weekend mini-project (goal, scope, steps, repository skeleton, README outline, done criteria, how it shows the
  skill; task class drafting). Link the GitHub repository you built; once it has commits and is not a fork you can confirm the skill.
  A plan never adds a skill. MCP: `plan_proof_project`, `list_proof_projects`, `link_proof_project_repository`,
  `confirm_proof_project_evidence`.
- **Jury** (application tab): a rushed HR screener, a sceptical tech lead and a hiring manager read the current packet (tailored or
  master resume, letter, answers, offer, confirmed facts) and give a verdict, objections that quote the packet and what would change
  their mind, then a debate and synthesis. At most four model calls (task class review), budget-checked first; objections whose quote
  is not in the packet are removed. Advice only: no edit, no score. MCP: `run_hiring_committee`, `get_hiring_committee`.

## Profile page

`/candidates/{id}/profile` is where you maintain your own career data: header (name, headline, location, about), links
(GitHub, LinkedIn, portfolio, website), experience, education, skills (free text, optional level, years and "where used"),
certifications, projects and languages. Entries can be added, edited, deleted and reordered, and the page works for a brand
new candidate. Everything you save is mirrored into the evidence vault as a "Profile (self-declared)" source with confirmed,
candidate-attested claims, so tailoring, matching, the advisor, radar and the simulator use it. A GitHub link offers
"Import from GitHub" and a LinkedIn link points to the LinkedIn export/paste import; nothing is fetched without a click.
Career lenses, which only change emphasis, stay on the candidate page.

## Security model in brief

- Private workspace, Argon2id passwords, hashed opaque sessions, `SameSite=Lax` cookies plus an Origin check, sign-in and
  expensive-route rate limits.
- Authorization lives in services and the database (composite foreign keys), not in prompts: every service call takes an
  actor with workspace, role and candidate scope; MCP tokens are read-only actors limited to the candidates you chose (or all candidates when you explicitly choose that); only the two write scopes let specific services write.
- Job pages, repositories, skills, tool output and model output are untrusted: SSRF-safe pinned fetching, bounded archive
  and upload handling, untrusted-data boundaries in prompts, schema-validated outputs, proposals instead of direct edits.
- Credentials encrypted with AES-256-GCM; logs and errors redact secrets and ORM parameters; telemetry is off.
- Workspace model budget (daily and monthly caps) and per-run limits; candidate export and irreversible deletion.

Details, fixes and open items: [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md).

## Limitations

Read [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md). The ones that matter first: most providers and MCP clients are not
verified live; layout reconstruction is proven only on PDFs this renderer produced; no ATS pass claim is made (checks
verify that an export parses back to the expected text); skill scripts never run; one owner account per installation
and no password reset; export, deletion and budget have APIs but no screens yet; demo mode is an anonymous owner of the
demo workspace and must be off on any reachable server.

## Documentation

| | |
|---|---|
| [Implementation status](docs/IMPLEMENTATION_STATUS.md) | milestones, acceptance matrix A01-A25, verified commands |
| [Feature matrix](docs/FEATURE_MATRIX.md) | F01-F16 status |
| [Architecture decisions](docs/ARCHITECTURE_DECISIONS.md) | ADR index, records in `docs/adr/` |
| [Skills registry](docs/SKILLS_REGISTRY.md) | import, audit, pin, select |
| [Spoken interview](docs/SPOKEN_INTERVIEW.md) | consent, recording/upload/typed transcript, local Whisper setup, privacy |
| [Deployment](docs/DEPLOYMENT.md) | Compose, TLS, backup, restore, rotation, troubleshooting |
| [Security review](docs/SECURITY_REVIEW.md) | findings, fixes, open items |
| [Known issues](docs/KNOWN_ISSUES.md), [Next steps](docs/NEXT_STEPS.md) | |
| [Third-party notices](licenses/THIRD_PARTY_NOTICES.md) | dependency licenses, ResumeSkills and font attribution |

## License

The project source is not published under an open-source license (`UNLICENSED` in `package.json`). Third-party licenses are
listed in `licenses/THIRD_PARTY_NOTICES.md`.
