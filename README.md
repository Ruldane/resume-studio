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
| `jobs:read` | `list_applications`, `get_application_context` |
| `documents:read` | `list_documents`, `get_document`, `list_proposals` |
| `proposals:write` | `propose_document_edit` (a **pending** proposal; you accept it in the app) |
| `render:draft` | `render_draft_preview` (watermarked draft) |
| `candidates:write` | `create_candidate` (all-candidates tokens only), `update_candidate` |
| `profile:write` | `get_profile`, `update_profile` (header and every section: add, update, delete, reorder in one atomic call), `add_profile_entry`, `update_profile_entry`, `delete_profile_entry`, `reorder_profile_entries`, `import_github_evidence`, `import_text_evidence` |

The two write scopes are shown as "Changes data" in the token form. Profile entries are the candidate's own statements: they
are saved as confirmed, candidate-attested evidence, so give `profile:write` only to an agent you trust to write facts you
stated. Evidence imports (`import_*`) create **proposed** claims that you confirm in the app. Profile writes use the same
validation, revisions (the `revision` argument is the value from `get_profile`) and audit as the Profile page; audit rows
record the token label. The agent cannot approve, apply or export a final document or mark anything as applied; you do that
in the app. Tested with the official SDK in process (including an empty workspace); no commercial MCP client has been
connected yet.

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
