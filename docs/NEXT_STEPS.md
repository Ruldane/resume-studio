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
