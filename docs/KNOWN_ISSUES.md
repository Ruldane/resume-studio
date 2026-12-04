# Known issues and limitations

Ordered by how likely they are to affect a real user. Security-specific open items (O1-O9) are explained in
[SECURITY_REVIEW.md](SECURITY_REVIEW.md); they are repeated here only when users need to know.

## Integrations not verified live

- **AI providers.** Only Anthropic `claude-haiku-5-5` was exercised live: capability test, one tailoring run, one cover
  letter and question drafts, all on synthetic demo data. The Z.AI (GLM) key is valid but the account has no balance
  (provider error 1113), so no GLM completion was seen. OpenAI, Gemini, OpenRouter and Ollama were never called live; their
  adapters are covered by contract tests with scripted responses, which are not proof of live compatibility. The M7
  per-request address check on provider fetches was not re-run live either.
- **MCP.** No real external client (Claude Desktop, an IDE agent) has been connected to `/api/mcp`, and no real
  third-party MCP server has been connected through the client. Tests drive both directions through the official SDK in
  process.
- **Docker Compose.** The image builds and its migrate, seed, web and PDF render steps were verified with `docker run`
  against a throwaway database. `docker compose --profile app up --build` as documented and the GitHub Actions workflow
  have not been executed end to end.

- **Tremplin.** Verified live on 2026-12-02 through the UI against a local Tremplin: link, test connection (24 tools with a
  scoped token), sync (6 proposed facts from 2 quizzes, 1 study session and 3 programmes; 251 CV-derived proofs skipped), posting
  write and gap read. The plan call itself was refused live with `replan_open` because a replanning was already waiting in
  Tremplin, so a successful `gap_plan_missing_skills` proposal has only been seen in tests. Tremplin plans only skills that its
  own gap analysis lists as "to add" or "out of scope", under its own names: the gaps are matched to those names (case and
  accents ignored), and when none match, Tremplin's own missing skills are sent instead and the message says so. While its
  analysis is `pending` the answer is `gap_pending`: call it again after a minute. Tremplin refuses a mandatory requirement that
  names no skill, so experience, degree or language lines are sent as non-mandatory text. Tremplin labels and skill names are
  often French and are kept verbatim inside the proposed English claims (nothing is translated). A programme claim states
  learning in progress and its wording includes the skill list, so a programme that gains skills proposes one more claim next to
  the earlier one. Quiz rows are worded "Completed the Tremplin assessment ... with a score of N%" (no pass/fail is asserted, since
  Tremplin's pass threshold is not part of the proof); review each proposed claim before confirming it. The posting language
  sent to Tremplin is a small French/English guess, not a language detector.

## Product limits

- **Profile and evidence duplicates.** The profile is mirrored into its own `manual_entry` source. A CV import that lists the
  same job creates a second set of claims (different entity key), so the evidence vault can show a role twice; there is no
  cross-source merge yet. The profile `about` text and links are deliberately not evidence.
- **MCP `profile:write` asserts facts.** An agent with this scope writes confirmed, candidate-attested claims without a
  per-fact human review (audited with the token label). Grant it only to agents you trust to write what you stated.
- **Profile UI** was exercised by a manual browser smoke run, not by a committed E2E test, and has no screenshot set yet.
- **Spoken interview** speech-to-text (a real Whisper server) and microphone recording in a real browser are untested live;
  automated tests cover only a fake transcriber and synthetic audio headers. See `docs/SPOKEN_INTERVIEW.md`.
- **Reconstruction** of an uploaded resume layout was validated only on PDFs produced by this renderer. Third-party CVs
  (scans, designer templates, multi-column PDFs) are not proven; the report states its uncertainty.
- **No ATS claims.** Checks measure whether the exact exported file parses into the expected text and critical fields with
  the bundled parsers (98 percent token recall threshold). They are not an ATS pass probability and no commercial ATS was
  tested.
- **Skill scripts never run** (no sandbox). They are stored and shown. The local stdio MCP bridge (P1) is not implemented.
- **Job login walls:** only HTTP error statuses are refused; a 200 response that is a login form is stored as its readable
  text. Use the paste fallback.
- **No OCR, no embeddings, no web search for company research, no calendar/CSV export.** Matching is deterministic
  lexical and taxonomy based.
- **Object storage** is the local filesystem only. `STORAGE_DRIVER` is informational (only `local` exists) and no `S3_*` variable is read.
- **Candidate export, deletion and budget caps have API and service tests but no UI controls yet**; settings can be changed
  with `GET/PUT /api/v1/budget`, `GET /api/v1/candidates/{id}/export`, `POST /candidates/{id}/deletion` and
  `DELETE /candidates/{id}`.
- **Retention:** no per-record retention windows or 30-day trash. Deletion is immediate and irreversible. Database
  backups keep deleted data until they expire; provider-side retention is outside the app's control.
- **Accounts:** one private owner per installation. No password reset, change, MFA or invitations. `AUTH_SECRET` is
  reserved and not read by the current code.
- **Synthetic demo only:** all bundled data (demo candidates, ResumeSkills fixture content) is fictional or public; no
  real personal data ships.

## Security items to know before exposing the app

- Set `DEMO_MODE=false`, `BOOTSTRAP_TOKEN`, `APP_BASE_URL=https://...` and put TLS (with HSTS) in front. Rate limiters are
  per process; set `TRUST_PROXY=true` only behind a proxy that rewrites `X-Forwarded-For`.
- CSP still allows inline scripts (Next.js bootstrap); a nonce-based policy needs a UI-layer change.
- DNS rebinding: provider and MCP-client connections check the resolved address immediately before connecting but do not
  pin the socket to it.

## Licensing and provenance

- **ResumeSkills is pinned by the 7-character prefix `74ae19e` only.** The full 40-character commit SHA was never recorded
  in the repository, so the pin cannot be independently re-verified from this repo alone. Fix: resolve the SHA from the
  upstream repository (`git ls-remote`) and store it in `CURATED_DEFS` (`packages/services/src/skills.ts`) and
  `licenses/THIRD_PARTY_NOTICES.md`. The vendored copy keeps its MIT `LICENSE`.
- `licenses/THIRD_PARTY_NOTICES.md` was generated on Windows: 59 platform-specific optional packages (esbuild, sharp and
  similar native builds for other systems) show `UNKNOWN (not installed on this platform)`. Regenerate on Linux to see
  those. The Windows `@img/sharp-win32-x64` build carries an LGPL-3.0-or-later component (libvips); evaluate whether Next.js
  image optimisation is needed before redistributing images that include sharp.
- Debian packages in the Docker image (Chromium and others) keep their own licenses.

## Operational

- The test suite for concurrency (advisory lock in setup, queue claims) runs on PGlite, which serialises connections;
  real parallel behaviour on PostgreSQL is by design, not stress-tested.
- Performance targets (SPEC §18.3) have not been benchmarked. One measurement: a 2-page PDF export through the API in the
  built container took 0.9 s warm.
- `scripts/backup.sh` and `scripts/restore.sh` were syntax-checked and their `pg_dump` / `pg_restore` core was proven by
  a manual restore drill; the scripts themselves have not been run end to end.
- Sessions are never pruned from the database; expired rows accumulate slowly.
- Key rotation: old keys stay readable through `ENCRYPTION_KEYS_PREVIOUS` and new or re-saved credentials use the new key id,
  but there is no bulk re-encryption command (`SecretBox.rotate` exists and is unused). Keep the old key until every
  provider and MCP credential has been re-saved or deleted.
