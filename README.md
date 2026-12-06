<div align="center">

# Resume Studio

### The evidence-led application workbench, and the career half of **Tremplin**

**Every line an employer reads traces back to something you can prove.**

![Node](https://img.shields.io/badge/node-%E2%89%A5%2024.11-3c873a?style=flat-square&logo=node.js&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-app%20router-000000?style=flat-square&logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-336791?style=flat-square&logo=postgresql&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-220%2B%20tools-8a5cf6?style=flat-square)
![Tremplin](https://img.shields.io/badge/linked%20to-Tremplin-f97316?style=flat-square)
![Self-hosted](https://img.shields.io/badge/self--hosted-127.0.0.1%20only-555?style=flat-square)

[Why](#why-resume-studio) ·
[Tremplin](#resume-studio--tremplin) ·
[How it works](#how-it-works) ·
[Quick start](#quick-start) ·
[Agents and MCP](#plug-in-your-own-agent-mcp) ·
[Architecture](#architecture) ·
[Docs](#documentation)

<img src="docs/screenshots/document-workbench-1440x900-light.png" alt="The document workbench with the synthetic demo candidate: structured editor on the left, live two-page preview in the centre, deterministic checks on the right" width="900">
<br><sub>The document workbench (synthetic demo candidate): editor, live paginated preview, deterministic checks</sub>

</div>

---

## Why Resume Studio

Most AI resume tools write well and check nothing. They round up job titles, invent metrics and promise an "ATS score".
Resume Studio does the opposite:

| Resume Studio | Typical AI resume tool |
|---|---|
| Every claim is tied to a source span you confirmed | The model fills gaps with plausible text |
| AI changes arrive as **proposals** you accept or reject | The model rewrites the document in place |
| Exports are re-parsed and checked against the expected text | "ATS-friendly" is asserted, never tested |
| Nothing is ever sent to an employer | Auto-apply bots |
| Runs on your machine, with your keys, or with **no key at all** through Claude Code or Codex | Your CV goes to someone else's cloud |
| Linked to **Tremplin**: the skills you lack become a learning plan | A gap is a dead end |

It is self-hosted, private by default, and all its screens, prompts and generated documents are in English.

---

## Resume Studio + Tremplin

Resume Studio is one half of a pair. **[Tremplin](#what-tremplin-is)** is the learning and career platform (programmes,
lessons, quizzes, study sessions, skill gaps) and Resume Studio is where those skills turn into applications. Each app has
its own database and its own MCP server, and they talk to each other through a per-candidate link you create.

```mermaid
flowchart LR
    subgraph T["Tremplin: learn"]
        direction TB
        T1["Programmes and lessons"]
        T2["Quizzes and study sessions"]
        T3["Skill gap analysis"]
        T4["Learning plan for missing skills"]
    end

    subgraph R["Resume Studio: prove and apply"]
        direction TB
        R1["Evidence vault"]
        R2["Requirement matching"]
        R3["Tailored resume, letter, answers"]
        R4["Results and interviews"]
    end

    T2 -- "sync: learning records" --> R1
    T1 -- "sync: programmes in progress" --> R1
    R2 -- "Plan these gaps in Tremplin" --> T3
    T3 --> T4
    T4 -. "you learn, Tremplin records it" .-> T2
    R1 --> R2 --> R3 --> R4

    classDef tremplin fill:#fff7ed,stroke:#f97316,color:#7c2d12
    classDef studio fill:#eef2ff,stroke:#6366f1,color:#312e81
    class T1,T2,T3,T4 tremplin
    class R1,R2,R3,R4 studio
```

**The loop in one sentence:** a job posting shows what you are missing, Tremplin plans how to learn it, and what you
learn comes back as evidence you can cite, once you confirm it.

### What crosses the link

| Direction | What | How it lands |
|---|---|---|
| Tremplin → Resume Studio | Quiz results, study sessions, programmes you are following | **Proposed** claims in a `tremplin_learning` source, worded as learning ("Currently following ...", "Completed the Tremplin assessment ... with a score of N%"), never as work experience. You confirm or reject each one. |
| Resume Studio → Tremplin | A job posting and up to 10 missing skills from its requirement matching | Written once as a Tremplin posting, then Tremplin's gap analysis is relaunched and asked to plan the skills it lists |
| Never | Your Tremplin token, your CV-derived proofs (skipped to avoid a loop), anything for an employer | |

### How a sync works

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant RS as Resume Studio
    participant TC as Tremplin client<br/>(node:http, pinned host)
    participant TM as Tremplin MCP<br/>/mcp
    participant V as Evidence vault

    You->>RS: Profile > Sync from Tremplin
    RS->>TC: unseal the token (AES-256-GCM)
    TC->>TM: tools/call skill_transfer_list_proofs
    TM-->>TC: JSON or one SSE event
    Note over TC: strips untrusted-data tags and control characters,<br/>caps sizes, retries a 429 honouring Retry-After
    TC-->>RS: learning records
    RS->>RS: skip CV-derived rows, skip claims you already rejected
    RS->>V: one PROPOSED claim per quiz, session and programme
    V-->>You: "6 new facts to review"
    You->>V: confirm, pick or reject
    V->>RS: confirmed facts re-run matching on open applications
```

### How a gap becomes a learning plan

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant RS as Resume Studio
    participant TM as Tremplin MCP

    You->>RS: Offer card > Plan these gaps in Tremplin
    alt posting not written yet
        RS->>TM: postings_write_posting
        TM-->>RS: posting id (remembered per application)
    end
    RS->>TM: postings_relaunch_gap
    RS->>TM: gap_get_gap
    alt analysis still pending
        TM-->>RS: pending
        RS-->>You: gap_pending, try again in a minute
    else analysis ready
        RS->>RS: match your gaps to Tremplin's skill names<br/>(case and accents ignored)
        RS->>TM: gap_plan_missing_skills
        TM-->>You: a plan to approve in Tremplin
    end
```

Setup: Settings > Integrations > **Tremplin**, then paste a Tremplin token (Skills, Transfer checks, Postings, Skill gaps) and
the address. From Docker, Tremplin is reached at `host.docker.internal:8000` with `Host: 127.0.0.1:8000`; allowed addresses are
listed in `TREMPLIN_ALLOWED_HOSTS`. The same actions exist over MCP: `get_tremplin_link`, `sync_tremplin_learning` and
`plan_gap_in_tremplin`. Live verification status and quirks: [Known issues](docs/KNOWN_ISSUES.md).

### What Tremplin is

Tremplin is a separate, local learning and career platform (FastAPI, Docker, its own MCP server). It builds programmes
from your goals, generates lessons and quizzes, tracks study sessions and spaced repetition, analyses job postings against
your skills and plans what to learn next. Resume Studio works fully without it; the link is optional and per candidate.

---

## How it works

### 1. From a job posting to a packet you send yourself

```mermaid
flowchart TD
    A["Job posting<br/>URL (SSRF-safe fetch) or pasted text"] --> B["Immutable snapshot"]
    B --> C["Requirement extraction"]
    C --> D{"Requirement matching<br/>against confirmed evidence"}
    D -->|direct / partial| E["Offer card<br/>fit 1-5 with reasons, never a chance"]
    D -->|missing| G["Gap"]
    G --> G1["Plan a proof project"]
    G --> G2["Plan these gaps in Tremplin"]
    E --> F["Tailoring run<br/>fork of the master resume"]
    F --> P["Proposals<br/>each change cites its claims"]
    P --> RT{"Review tray"}
    RT -->|accept| DOC["Document version"]
    RT -->|reject| OL["Omission ledger"]
    DOC --> AP["Approve this exact version"]
    AP --> EX["Deterministic export<br/>PDF, DOCX, Markdown, JSON"]
    EX --> VER["Re-parse and compare<br/>with the expected text"]
    VER --> PK["Application packet<br/>resume, letter, answers"]
    PK --> YOU(["You send it yourself"])
    YOU --> MA["Mark as applied<br/>freezes what you sent"]

    style YOU fill:#dcfce7,stroke:#16a34a,color:#14532d
    style G2 fill:#fff7ed,stroke:#f97316,color:#7c2d12
```

### 2. The evidence trust pipeline

Nothing reaches an employer-facing document without passing through your hands first.

```mermaid
flowchart LR
    subgraph S["Sources (untrusted)"]
        S1["CV PDF / DOCX"]
        S2["LinkedIn export"]
        S3["GitHub repositories"]
        S4["Course docs and links"]
        S5["Spoken interview"]
        S6["Tremplin learning"]
    end
    S --> X["Extraction<br/>span-level provenance"]
    X --> PR["PROPOSED claim"]
    PR --> CF{"Conflict check"}
    CF --> REV{"You review"}
    REV -->|confirm| OK["CONFIRMED claim"]
    REV -->|reject| NO["Rejected<br/>never re-proposed"]
    REV -->|dispute| DIS["Disputed"]
    PF["Profile page<br/>your own statements"] --> OK
    OK --> USE["Matching, tailoring,<br/>letters, answers, advisor"]
    USE --> G["Host guards<br/>schema, evidence and number checks"]
    G --> PROP["Pending proposal"]

    style OK fill:#dcfce7,stroke:#16a34a,color:#14532d
    style NO fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style S6 fill:#fff7ed,stroke:#f97316,color:#7c2d12
```

### 3. Where an application goes after you apply

```mermaid
stateDiagram-v2
    direction LR
    [*] --> saved
    saved --> analyzing
    analyzing --> drafting
    drafting --> ready
    ready --> applied: Mark as applied (you sent it)
    applied --> contacted: a recruiter got in touch
    applied --> interviewing
    contacted --> interviewing
    interviewing --> offer
    interviewing --> rejected
    applied --> rejected
    applied --> withdrawn
    offer --> archived
    rejected --> archived
    withdrawn --> archived
```

The **Results** page reads this history: response, interview and offer rates, time to first answer, follow-ups due at 7, 14
and 30 days, by month and by career lens. Each application has an **interview log** (rounds, questions, how it went,
employer feedback) that feeds the recurring strengths and questions to practise.

### 4. Who does the model work

```mermaid
flowchart TD
    T["A model task<br/>tailoring, review, advisor, letter, interview, extraction"] --> RT{"Settings > AI routing"}
    RT -->|API providers| P["Your provider key<br/>Anthropic, OpenAI, Gemini, Z.AI, OpenRouter, Ollama, compatible"]
    RT -->|External agent| Q["Model task queued<br/>exact prompt + output schema"]
    RT -->|Hybrid| H["Per task class"]
    H --> P
    H --> Q
    Q --> AG["Claude Code or Codex<br/>over MCP"]
    AG -->|submit_model_output| V
    P --> V["Same validation for both<br/>schemas, evidence and number guards"]
    V --> R["Draft or pending proposal"]
    B["Workspace budget<br/>daily and monthly caps"] -.-> P
```

In **external-agent mode** Resume Studio makes no provider call and needs no API key: your own Claude Code or Codex session
answers the model tasks through MCP, and the app validates the output exactly as it would a provider's.

```mermaid
sequenceDiagram
    actor Dev as Claude Code / Codex
    participant MCP as Resume Studio MCP
    participant Run as Run engine

    Dev->>MCP: ask_advisor(question)
    MCP->>Run: start
    Run-->>MCP: model_task_pending, taskIds
    MCP-->>Dev: model_task_pending
    Dev->>MCP: get_model_task(id)
    MCP-->>Dev: system prompt, prompt, output schema
    Dev->>Dev: reason with its own model
    Dev->>MCP: submit_model_output(id, output)
    MCP->>Run: validate (at most 5 attempts) and resume
    Run-->>Dev: the advisor reply, the next task or the resumed run
```

---

## What is in the box

| | |
|---|---|
| **Candidates and lenses** | Several candidates per workspace, several career lenses each (emphasis only, same facts). No data crosses candidates. |
| **Profile** | LinkedIn-style page for your own career data, mirrored into the vault as confirmed, candidate-attested claims. Documents & context: courses, certificates, links. |
| **Evidence vault** | Span-level provenance, conflict detection, review before use; imports from CV, LinkedIn, GitHub, documents, spoken interviews and Tremplin. |
| **Job intelligence** | SSRF-safe intake, immutable snapshots, requirement matching (direct / partial / missing / unknown), offer card, employer ledger, market radar. |
| **Document workbench** | Structured resume editor with history, proposals, omission ledger, templates and design atelier, live paginated preview, hard page limit (two pages by default, never a forced one-pager). |
| **Application copilot** | Cover letter, screening questions with enforced limits and confirmation of sensitive facts, answer bank, consistency checks, packet. |
| **Practice** | Advisor, the Jury (HR screener, tech lead, hiring manager), interview simulator (EN/FR), spoken interview with local Whisper. |
| **Results** | Rates, follow-ups, "What you sent" frozen at apply time, interview log and insights. |
| **Skills** | 30+ portable `SKILL.md` packages built in (ResumeSkills, career-ops), community packs importable, audited and pinned; scripts never run. |
| **Workflows** | Durable runs on a PostgreSQL queue with a worker, DAG builder, runs that wait for you. |
| **MCP** | Server with 220+ tools and full parity with the app (guarded by a test), MCP client for external read tools, Tremplin link. |
| **Privacy** | Encrypted credentials, workspace budget, candidate export and permanent deletion, telemetry off. |

<table>
<tr>
<td><img src="docs/screenshots/design-after-desk-1366.png" alt="The Desk overview"></td>
<td><img src="docs/screenshots/offer-card-desktop.png" alt="Offer card with fit and gaps"></td>
</tr>
<tr>
<td align="center"><sub>The Desk: what needs you today</sub></td>
<td align="center"><sub>Offer card: fit, gaps, Plan these gaps in Tremplin</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/design-after-profile-1366.png" alt="Candidate profile page"></td>
<td><img src="docs/screenshots/design-after-integrations-1366.png" alt="Integrations: MCP tokens and Tremplin"></td>
</tr>
<tr>
<td align="center"><sub>Profile: your own career data</sub></td>
<td align="center"><sub>Integrations: MCP server and tokens</sub></td>
</tr>
</table>

<sub>Every screenshot comes from the synthetic demo workspace: Avery Lindqvist and the companies shown are fictional.</sub>

---

## Quick start

### With Docker Compose

Requires Docker with Compose v2.

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # paste into ENCRYPTION_KEY (and AUTH_SECRET)
docker compose --profile app up --build
```

Open <http://127.0.0.1:3000>. The first start applies migrations and seeds a clearly labeled **synthetic demo workspace**
(fictional people and companies). Choose **Enter demo** on the sign-in page: editing, previewing and exporting work with no
AI provider and no paid key. For your own data, open `/setup` and create the owner account. The stack binds to 127.0.0.1 only.

To link Tremplin, start it first (`docker compose up -d` in its own folder, health at
<http://127.0.0.1:8000/api/v1/health>), then follow [the setup above](#how-a-gap-becomes-a-learning-plan).

### For development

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
| `pnpm test:e2e` | Playwright against a running server (see `apps/web/playwright.config.ts`) |
| `pnpm db:migrate` / `pnpm seed:demo` | Apply migrations / seed the demo workspace (idempotent) |
| `node scripts/generate-third-party-notices.mjs` | Regenerate `licenses/THIRD_PARTY_NOTICES.md` |
| `scripts/backup.sh`, `scripts/restore.sh` | Database and object backups, restore into an empty target |

Full deployment notes (TLS, backups, upgrades, remote use): [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

---

## Plug in your own agent (MCP)

### What MCP is, and why it matters here

The [Model Context Protocol](https://modelcontextprotocol.io) is an open standard that lets an AI agent discover and call
**tools** exposed by an application. Resume Studio speaks it in three ways:

| Role | Where | What it does |
|---|---|---|
| **MCP server** | `/api/mcp` in this app | Lets Claude Code, Codex or any MCP client drive Resume Studio: read your evidence, import a posting, propose resume edits, draft a letter, answer model tasks, approve and export if you allow it. 220+ tools, full parity with the app. |
| **Tremplin client** | `packages/mcp/src/tremplin-client.ts` | Resume Studio calls **Tremplin's** MCP server to read learning records and to hand over postings and skill gaps. |
| **MCP client** | Settings > Integrations > Connections | Connects external MCP servers whose read tools a workflow may use. Nothing is enabled by default, write tools are never called automatically, results are untrusted data. |

So one agent session can sit between both apps: read a posting in Resume Studio, look at your gap in Tremplin, then come
back and tailor the resume, each app enforcing its own token and its own rules.

### Three ways to use it

1. **Agent as an assistant, app as the source of truth.** "Import this posting, match it and tell me what I am missing."
   The agent uses read and `applications:write` tools; everything it writes is a draft or a pending proposal you review in
   the app.
2. **Agent as the model (external-agent mode).** Settings > AI routing > External agent. Resume Studio holds no API key and
   makes no provider call: every model step (tailoring, review, advisor, letter, interview, extraction) becomes a
   **model task** that your Claude Code or Codex session answers with `get_model_task` then `submit_model_output`
   ([diagram above](#4-who-does-the-model-work)). Your agent subscription does the reasoning; the app still validates
   every answer.
3. **Agent as you, under supervision.** With `approve` and `export:final` an agent can confirm claims, accept proposals,
   approve a version and build the final packet. Grant these only to a session you watch.

### How a call travels

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent<br/>(Claude Code / Codex)
    participant E as /api/mcp<br/>Streamable HTTP, stateless
    participant K as Token check
    participant T as MCP tool
    participant S as Service
    participant DB as PostgreSQL

    A->>E: POST tools/list<br/>Authorization: Bearer rs_mcp_...
    E->>K: hash the token, look it up
    K-->>E: actor: workspace, scopes, candidates, expiry
    E-->>A: only the tools this token's scopes allow
    A->>E: POST tools/call create_tailored_resume_copy {...}
    E->>K: same check (revocation applies on the next call)
    E->>T: validated input (zod)
    T->>S: service call with the token actor
    S->>S: re-check scope, role and candidate<br/>(the tool is not trusted either)
    S->>DB: write, revision, audit row with the token label
    DB-->>A: result, or a clear refusal (403 scope, 409 stale, ...)
```

- **Tokens** are created in Settings > Integrations, shown once, stored hashed, limited to the candidates you choose (or
  all candidates of the workspace, including future ones) and expire after at most 365 days.
- **Scopes** decide which tools exist for a token; a tool that needs a missing scope is not even listed.
- **Services re-check** everything: a token actor has a read-only role, and write services accept it only with the named
  scope. Prompts are never the security boundary.
- **Same gates as the app:** a stale proposal or revision is refused (409), a final export needs the exact current version
  approved, a packet is refused while anything is unapproved, stale or inconsistent.
- **Files** come back as base64, read in chunks above 1.5 MB.
- **Parity is tested:** `packages/mcp/src/parity.test.ts` fails if the web app reaches a service method no tool reaches.
  App-only methods (sign-in, tokens, provider keys, the Tremplin token) are listed there with their reason.

### Scopes at a glance

| Group | Scopes | Examples |
|---|---|---|
| Read only | `workspace:read`, `candidates:read`, `jobs:read`, `documents:read` | `list_candidates`, `search_career_evidence`, `get_offer_card`, `get_document_content`, `get_application_results`, `get_tremplin_link` |
| Changes data | `applications:write`, `evidence:write`, `documents:write`, `profile:write`, `candidates:write`, `proposals:write`, `radar:write`, `skills:write`, `workflows:write`, `render:draft` | `import_job_posting`, `run_requirement_matching`, `create_tailored_resume_copy`, `propose_document_edit`, `import_resume_file`, `sync_tremplin_learning`, `plan_gap_in_tremplin` |
| Model work | `model:work`, `ai:run` | `start_tailoring`, `draft_cover_letter`, `ask_advisor`, `run_hiring_committee`, `get_model_task`, `submit_model_output` |
| Approvals and final output | `approve`, `export:final` | `resolve_proposal`, `decide_claim`, `approve_document`, `export_document_final`, `build_application_packet`, `mark_application_applied` |
| Privacy | `privacy` | `export_candidate_data`, `delete_candidate` (exact name required) |

Every tool, scope by scope: **[docs/MCP.md](docs/MCP.md)**.

### Connect Claude Code or Codex

Create a token in Settings > Integrations and keep it in an environment variable, never in a committed file.

**Claude Code**, project `.mcp.json`:

```json
{
  "mcpServers": {
    "resume-studio": {
      "type": "http",
      "url": "http://127.0.0.1:3000/api/mcp",
      "headers": { "Authorization": "Bearer ${RESUME_STUDIO_MCP_TOKEN}" }
    }
  }
}
```

**Codex**, `~/.codex/config.toml`:

```toml
[mcp_servers.resume-studio]
url = "http://127.0.0.1:3000/api/mcp"
bearer_token_env_var = "RESUME_STUDIO_MCP_TOKEN"
```

Add Tremplin the same way (`http://127.0.0.1:8000/mcp` with a Tremplin token) and the agent sees both apps.

### A full application, driven by an agent

```mermaid
flowchart TD
    S(["'Here is a job link, prepare my application'"]) --> I["import_job_posting<br/>create_application"]
    I --> M["run_requirement_matching<br/>get_offer_card"]
    M --> Q{"Gaps?"}
    Q -->|yes| TP["plan_gap_in_tremplin"]
    Q -->|covered| TR
    TP --> TR["create_tailored_resume_copy<br/>start_tailoring"]
    TR --> MT{"External-agent mode?"}
    MT -->|yes| LOOP["get_model_task → submit_model_output<br/>until the run resumes"]
    MT -->|no| PROV["provider does the work"]
    LOOP --> P["Pending proposals"]
    PROV --> P
    P --> L["draft_cover_letter<br/>draft_application_answers"]
    L --> J["run_hiring_committee<br/>(the Jury reads the packet)"]
    J --> H(["You review in the app:<br/>accept, approve, export"])
    H --> SEND(["You send it, then<br/>mark_application_applied"])

    style TP fill:#fff7ed,stroke:#f97316,color:#7c2d12
    style H fill:#dcfce7,stroke:#16a34a,color:#14532d
    style SEND fill:#dcfce7,stroke:#16a34a,color:#14532d
```

### The bigger picture

```mermaid
flowchart LR
    subgraph Agents["Your agents"]
        CC["Claude Code"]
        CX["Codex"]
        OT["Any MCP client"]
    end
    subgraph RS["Resume Studio /api/mcp"]
        direction TB
        TOK{"Token<br/>scopes + candidates + expiry"}
        RD["Read<br/>workspace, candidates, jobs, documents"]
        WR["Change data<br/>applications, evidence, documents,<br/>radar, skills, workflows, model work"]
        AP["Approvals and final output<br/>approve, export:final"]
        PV["Privacy<br/>export, delete"]
    end
    subgraph Tr["Tremplin /mcp"]
        TT["Skills, postings, gaps,<br/>quizzes, programmes"]
    end
    Agents --> TOK
    TOK --> RD
    TOK --> WR
    TOK --> AP
    TOK --> PV
    WR -- "sync_tremplin_learning<br/>plan_gap_in_tremplin" --> Tr
    Agents -. "its own token" .-> Tr

    style AP fill:#fef3c7,stroke:#d97706,color:#78350f
    style PV fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style Tr fill:#fff7ed,stroke:#f97316,color:#7c2d12
```

An agent can mark an application as applied only to record that **you** applied. Nothing is ever sent to an employer, by
the app or through MCP. Verification status: tested with the official SDK client in process and connected to Claude
Code and Codex on a local install; see [Known issues](docs/KNOWN_ISSUES.md) for what is not covered.

---

## Architecture

A pnpm monorepo with strict boundaries: domain contracts at the bottom, services in the middle, adapters at the edges.

```mermaid
flowchart BT
    domain["domain<br/>zod contracts"]
    security["security<br/>secrets, SSRF, redaction"]
    db["db<br/>Drizzle schema, migrations"]
    documents["documents<br/>resume model"]
    intelligence["intelligence<br/>matching, checks"]
    ai["ai<br/>provider adapters"]
    skills["skills<br/>SKILL.md registry"]
    renderer["renderer<br/>PDF, DOCX, verify"]
    services["services<br/>use cases, authorization"]
    mcp["mcp<br/>server, client, Tremplin client"]
    web["apps/web<br/>Next.js UI + API"]
    worker["apps/worker<br/>run engine"]

    security --> domain
    db --> domain
    documents --> domain
    intelligence --> domain
    ai --> security
    skills --> security
    renderer --> documents
    services --> ai & db & intelligence & renderer & skills
    mcp --> services
    web --> mcp
    worker --> services
```

```mermaid
flowchart LR
    U(["You, in the browser"]) --> W["apps/web<br/>Next.js on 127.0.0.1:3000"]
    A(["Claude Code / Codex"]) --> M["/api/mcp"]
    M --- W
    W --> S["services"]
    WK["apps/worker"] --> S
    S --> PG[("PostgreSQL 17<br/>data + task queue")]
    S --> OBJ[("Object storage<br/>uploads, exports")]
    S --> RN["renderer"]
    S -. "consent required" .-> LLM["AI providers"]
    S -. "optional link" .-> TP["Tremplin<br/>127.0.0.1:8000/mcp"]

    style TP fill:#fff7ed,stroke:#f97316,color:#7c2d12
```

Key decisions are recorded as ADRs in [`docs/adr/`](docs/adr/), indexed in
[`docs/ARCHITECTURE_DECISIONS.md`](docs/ARCHITECTURE_DECISIONS.md).

### Continuous integration

```mermaid
flowchart LR
    PR["push to main<br/>or pull request"] --> V
    subgraph V["verify"]
        direction TB
        L["Biome"] --> TC["Typecheck"] --> VT["Vitest<br/>PGlite, mocked providers"] --> B["Production build"]
    end
    V --> I
    subgraph I["image"]
        direction TB
        D["Docker build"] --> UP["compose up"] --> H["Health check"] --> DL["Demo sign-in smoke test"]
    end
    MAN["manual dispatch"] -.-> E2E["Playwright E2E"]
```

Nothing in CI publishes, deploys or calls a model provider.

---

## Security model in brief

- Private workspace, Argon2id passwords, hashed opaque sessions, `SameSite=Lax` cookies plus an Origin check, rate limits on
  sign-in and expensive routes.
- Authorization lives in services and the database (composite foreign keys), not in prompts: every call carries an actor
  with workspace, role and candidate scope.
- Job pages, repositories, skills, tool output, model output and Tremplin answers are untrusted: SSRF-safe pinned fetching,
  bounded uploads and archives, untrusted-data boundaries in prompts, schema-validated outputs, proposals instead of edits.
- Credentials, including the Tremplin token, are sealed with AES-256-GCM; logs and errors redact secrets.
- Workspace model budget (daily and monthly caps) and per-run limits.

Details and open items: [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md).

---

## Honest limits

- Only Anthropic has been exercised live as an API provider; the others are covered by mocked contract tests.
- The Tremplin link was verified live (link, test, sync, posting, gap read); a successful live `gap_plan_missing_skills`
  has only been seen in tests so far.
- No ATS pass probability is ever claimed: checks verify that an export parses back to the expected text.
- Skill scripts never run. Scans and photos are not read (no OCR).
- Demo mode is an anonymous owner of the demo workspace: keep it off on any reachable server.

The full list: [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md).

---

## Documentation

| | |
|---|---|
| [Specification](SPEC.md) | Product, UI, architecture and acceptance criteria |
| [Implementation status](docs/IMPLEMENTATION_STATUS.md) | Milestones, acceptance matrix, verified commands |
| [MCP reference](docs/MCP.md) | Every tool, by scope, including Tremplin |
| [Feature matrix](docs/FEATURE_MATRIX.md) | Feature status |
| [Architecture decisions](docs/ARCHITECTURE_DECISIONS.md) | ADR index |
| [Design system](docs/DESIGN_SYSTEM.md) | The Editorial Intelligence Desk |
| [Skills registry](docs/SKILLS_REGISTRY.md) | Import, audit, pin, select |
| [Spoken interview](docs/SPOKEN_INTERVIEW.md) | Consent, transcripts, local Whisper |
| [Deployment](docs/DEPLOYMENT.md) | Compose, TLS, backup, restore, rotation |
| [Security review](docs/SECURITY_REVIEW.md) | Findings, fixes, open items |
| [Known issues](docs/KNOWN_ISSUES.md) · [Next steps](docs/NEXT_STEPS.md) | |
| [Agent instructions](AGENTS.md) | Rules for coding agents working on this repository |

## License

The project source is not published under an open-source license (`UNLICENSED` in `package.json`). Third-party licenses,
including ResumeSkills, career-ops and fonts, are listed in [`licenses/THIRD_PARTY_NOTICES.md`](licenses/THIRD_PARTY_NOTICES.md).
