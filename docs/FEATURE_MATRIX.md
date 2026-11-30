# Feature matrix (SPEC §1.2)

Status: **Done** = implemented with automated tests; **Partial** = works with a stated limit; **Not done**. Live
third-party verification is called out separately because mock contract tests are not proof of live compatibility.
Acceptance scenarios are in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

| ID | Capability | Priority | Status | Notes |
|---|---|---|---|---|
| F01 | Multiple candidates, profiles, context selection | P0 | Done | Candidate-scoped services and composite foreign keys; profiles are lenses over shared facts; `assertProfilesOfCandidate` refuses mixed identities. |
| F02 | Source vault | P0 | Partial | Pasted text and notes, LinkedIn export/paste, PDF/DOCX/TXT/MD uploads, public GitHub repositories (REST API, no clone). Portfolio pages, certifications and interview answers are stored as text sources or candidate answers; there is no portfolio crawler. No OCR: scanned PDFs are refused with guidance. |
| F03 | Evidence extraction, conflicts, provenance | P0 | Done | Deterministic extractor with exact span offsets, conflict detection that blocks confirmation, immutable snapshots. No embeddings. |
| F04 | Job ingestion, company research, snapshots | P0 | Done | URL (SSRF-safe fetch) and pasted text, immutable snapshots, notes. Company research uses only the posting and user notes; there is no web search. |
| F05 | Requirements, keywords, matching, strategy | P0 | Done | Deterministic lexical and taxonomy matching with direct/partial/missing/unknown; no semantic embeddings. |
| F06 | Provider manager | P0 / P1 | Partial | OpenAI, Anthropic, Z.AI GLM, OpenAI-compatible (P0); Ollama, Gemini, OpenRouter (P1) implemented behind one adapter interface. **Live-verified: Anthropic `claude-haiku-5-5` only.** Z.AI key valid, account without balance (error 1113). OpenAI, Gemini, OpenRouter, Ollama untested live. No automatic fallback between providers. |
| F07 | Skill Manager | P0 / P1 | Done | Import (Markdown, ZIP, GitHub, curated pack), create/edit/test/publish, versions, pins, bindings, quarantine, AI skill builder and evaluator. Scripts never run. See [SKILLS_REGISTRY.md](SKILLS_REGISTRY.md). |
| F08 | Harness, workflows, recovery | P0 / P1 | Done | Durable PostgreSQL task queue with leases, DAG validation, mandatory gates, human checkpoints, cancel/resume, visual builder. |
| F09 | Resume writer and reviews | P0 | Done | Tailoring with omission ledger; deterministic factual/completeness/ATS-style checks plus model reviews. Scores are not ATS pass predictions. |
| F10 | Editor, diff, versions, reconstruction, designs | P0 / P1 | Partial | Structured editor, history, proposals, four templates, design atelier, contact sheet. Reconstruction validated only on PDFs produced by this renderer. |
| F11 | Preview and exports | P0 | Done | PDF/DOCX/Markdown/JSON from one pipeline; each export re-parsed and compared with expected text; approval is bound to the exact content hash. |
| F12 | Persistent application chatbot | P0 | Done | Cover letter, screening questions with enforced limits and confirmation of sensitive facts, answer bank, consistency checks, follow-up drafts. Live: letter and question drafts verified with Anthropic on synthetic data. |
| F13 | MCP server and client | P0 / P1 | Partial | Server: 10 tools, 5 scopes, scoped hashed tokens. Client: https connections, discovered tools, consent per call, write tools never auto-invoked. Tested in process through the official SDK; **no real external client or third-party MCP server connected.** Local stdio bridge not implemented (P1). |
| F14 | Tracker, packet, interview prep | P0 / P1 | Partial | Tracker, packet ZIP with naming and checklist, interview prep and follow-up drafts. Calendar/CSV export (P1) not implemented. Nothing is ever submitted to an employer. |
| F15 | Privacy, self-host, secrets, scopes, export, deletion | P0 | Partial | Encryption at rest for credentials, scoped tokens, candidate export (JSON/ZIP) and permanent deletion, backup/restore scripts, Docker image. Export and deletion have no UI yet; retention settings (30-day trash) are not implemented; no GDPR compliance claim. |
| F16 | Advanced career skills | P2 | Not done | Salary negotiation, offer comparison, references and executive/academic/creative skills are not shipped. (The pinned ResumeSkills pack contains community versions; they are imported disabled and unreviewed.) |
