# Security review (M7)

Scope: the repository as of the M7 hardening pass, reviewed against SPEC §18.1. Method: reading the code paths
named below, grepping every route under `apps/web/src/app/api`, writing a failing test for each real defect, then
fixing it. This is a code review, not a penetration test: no external scan, fuzzing or third-party audit was done.
`pnpm audit --prod` (run 2026-11-30) reported "No known vulnerabilities found".

Status words: **Fixed** (change plus test), **Verified** (read and already correct, with the test that covers it),
**Open** (documented gap, also listed in [KNOWN_ISSUES.md](KNOWN_ISSUES.md)).

## 1. Findings fixed in this pass

| # | Finding | Fix and evidence |
|---|---|---|
| F1 | **No brute-force protection on sign-in.** `POST /api/v1/auth/login`, `/setup` and `/demo` had no limiter, so passwords could be guessed at full Argon2 speed. | `packages/services/src/auth.ts:92` takes a per-account token bucket (8 burst, 4 per minute, applied to unknown emails too so throttling does not reveal accounts; reset on success). `apps/web/src/server/http-guards.ts:25` rate-limits the three auth routes per client. Tests: `auth-limits.test.ts`, `http-guards.test.ts`. Checked in the built container: 8 wrong passwords, then `429` with `Retry-After`. |
| F2 | **Unbounded request bodies.** The 10 MB / 20 MB / 4 MB upload checks and the 2 MB JSON check read `Content-Length`, then called `req.formData()` / `req.text()`, which buffer the whole body. A chunked request (no `Content-Length`) or a lying header bypassed the cap and could exhaust memory. | `readBodyCapped` / `readFormCapped` (`http-guards.ts:59`) count bytes while streaming and abort at the cap. Used by `readJson` (`apps/web/src/server/api.ts`), the source upload, PDF reconstruction, screenshot import and skill ZIP routes. Tests: `http-guards.test.ts` (chunked stream without header, lying header, multipart). |
| F3 | **Candidate data and password hashes in logs.** Drizzle wraps failed queries in `DrizzleQueryError` whose `message` is `Failed query: <SQL>\nparams: <every bound value>`. `console.error(err.message)` in the API wrapper, the worker loop and the run step failure detail therefore wrote CV text, notes or hashes to logs and (truncated) to the visible run trace. | `safeErrorMessage` (`packages/security/src/redact.ts:416`) reduces ORM errors to the driver's reason and SQLSTATE and redacts secrets in everything else. Used in `api.ts:94`, `apps/worker/src/loop.ts`, `apps/worker/src/main.ts` and `packages/services/src/runs.ts` (`toFailure`). Test: `redact.test.ts`. |
| F4 | **Provider endpoints were only checked syntactically.** `packages/ai/src/adapter.ts:83` runs `assertSafeUrl` on the base URL, which never resolves DNS. A name that looks public but resolves to a private or metadata address was accepted and requested with the provider API key. | `packages/services/src/provider-fetch.ts` re-resolves the host before every provider request (`resolveAndCheck`), refuses non-https remote hosts and never follows redirects. Wired in `providers.ts:113` for runs, copilot, skill AI, question import and capability tests. Administrator-allow-listed `host:port` entries (Ollama) skip the address check, as designed. Tests: `provider-fetch.test.ts`. Residual risk: the DNS answer used for the check and the one used by the socket are separate lookups (see O2). Not re-run against a live provider after this change (no credentials used in this pass). |
| F5 | **Untrusted-block boundary could be closed early.** `untrustedBlock` only neutralised the exact lowercase text `</untrusted`; `</UNTRUSTED>` or `</ untrusted >` in a job posting or repository README ended the block and let the remainder read as instructions. | `packages/domain/src/policy.ts:15` now matches case-insensitively with optional whitespace. Test: `domain.test.ts`. |
| F6 | **First-run setup race.** Two concurrent `POST /auth/setup` requests could both pass `needsSetup()` and create two owners/workspaces. | `setupOwner` takes `pg_advisory_xact_lock` and re-checks inside the transaction (`auth.ts`). Test: `auth-limits.test.ts` (runs on PGlite, which serialises connections, so it checks the logic but cannot prove the Postgres lock under load). Mitigation that does not depend on this: set `BOOTSTRAP_TOKEN`. |
| F7 | **No workspace-level cost cap.** Only per-run budgets existed, so repeated runs, copilot drafts or skill generation were unbounded. | `packages/services/src/budget.ts`: owner-set daily/monthly call and token caps (defaults 300 calls/day, 3000/month), checked **before** every provider call in runs (`runs.ts:636`, `:1701`), copilot, career tools, question import and skill AI; usage is recorded as `model.usage` audit rows. Error `budget_exceeded` (HTTP 402) names the window and cap. Tests: `budget.test.ts`, `runs.test.ts` ("workspace model budget"). Soft cap: calls in flight when the cap is crossed finish. |
| F8 | **Rate limits were ad hoc** (provider test and MCP calls only). | One table, `PATH_LIMITS` (`http-guards.ts:25`), maps uploads, outbound-fetch routes (job URL, skill import), integration tests/calls and model-work routes to named policies in `packages/security/src/rate-limit.ts` (`ROUTE_LIMIT_POLICIES`). Failed MCP bearer authentication is limited per client before token lookup (`apps/web/src/app/api/mcp/route.ts:19`). Tests: `http-guards.test.ts`, `rate-limit.test.ts`. |
| F9 | **API JSON was cacheable.** Route responses had no `Cache-Control`. | `route()` sets `private, no-store` on JSON and error responses unless the route set its own (downloads already did). |
| F10 | **Empty env override broke migrations.** `MIGRATIONS_FOLDER=` (an empty line copied from a template) is not nullish, so `??` selected an empty path. | `packages/db/src/client.ts` uses `||`; `.env.example` leaves path overrides commented out. |

## 2. Review by control

### Authentication, sessions, CSRF
- Passwords: Argon2id through `node:crypto`, OWASP-minimum parameters, refuses hashes demanding more than 256 MiB (`password.ts`). Unknown emails are verified against a dummy hash for similar timing. **Verified** (`password.test.ts`, `services.test.ts`).
- Sessions: 256-bit random token, only its SHA-256 is stored (`auth.ts:49`), 30-day expiry checked on every request (`:143`), logout deletes the row. Cookie is `HttpOnly`, `SameSite=Lax`, `Secure` when `APP_BASE_URL` is https, path `/` (`apps/web/src/server/session.ts:23`). **Verified.** Expired session rows are never pruned (O6).
- CSRF: state-changing `route()` calls reject a cross-site `Origin` and `Sec-Fetch-Site: cross-site` (`api.ts:60`) on top of `SameSite=Lax`. Requests carrying neither header (non-browser clients) are allowed; they cannot carry the victim's cookie. **Verified** (cross-origin POST refused in the container smoke test).
- Setup: refused once a private owner exists; optional `BOOTSTRAP_TOKEN` compared with `timingSafeEqual`. On a reachable server without a token, the first visitor becomes owner: **always set `BOOTSTRAP_TOKEN` when exposing the app** (documented in DEPLOYMENT.md).
- No password change or reset flow exists (O7).

### Authorization and candidate isolation
- Every `route.ts` under `apps/web/src/app/api` was checked: all pass `actor` to a service except the four `auth/*` routes (intentionally anonymous, rate limited), `health` (no data), `mcp` (bearer token) and `skills/import/curated` (static catalogue, still behind `route()` session auth).
- Services, not routes, enforce access: `loadCandidate` (`candidates.ts:35`) checks workspace membership and `candidateInScope`, and answers `not_found` rather than `forbidden`; documents, proposals, artifacts, questions and the other candidate-owned loaders repeat `workspaceId` + `candidateInScope` (for example `documents.ts:96`, `copilot.ts` `loadQuestion`). Composite foreign keys `(id, candidate_id)` in `schema.ts` make a cross-candidate row impossible at the database level (`packages/db/src/ownership.test.ts`).
- MCP tokens map to a `viewer` actor with an explicit candidate list and scope list (`mcp-tokens.ts:96`); an empty list means no access. Revocation and expiry are read from the database on every call.
- Tests: `services.test.ts` and `evidence.test.ts` (A03), `jobs.test.ts`, `run-mcp.test.ts`, `mcp.test.ts`, `privacy.test.ts` (export/delete isolation).
- Jobs are workspace-level objects (postings are public content); applications, matches and everything derived from candidate data are candidate-scoped.

### SSRF and outbound requests
| Surface | Control | Status |
|---|---|---|
| Job URL fetch | `safeFetch` (`url-safety.ts:436`): http(s) only, blocked ports, one DNS lookup per hop validated and pinned into the socket (`pinnedLookup`, `:311`), manual redirect revalidation, size/time/content-type limits, no credential forwarding | Verified (`url-safety.test.ts`, `jobs.test.ts`) |
| GitHub import and skill import from GitHub | `safeFetch` / GitHub-hosts-only fetcher, token never forwarded, bounded tar reader that rejects links | Verified (`evidence.test.ts`, `skills.test.ts`, `github.test.ts`) |
| Provider requests | Syntax check at save time plus per-request DNS check and no redirects (F4); local hosts only through the administrator allowlist | Fixed, residual O2 |
| MCP client connections | https only, `resolveAndCheck` before the first request and every transport request, `redirect: 'error'`, secret sent only to that host (`packages/mcp/src/client.ts:37`) | Verified (`mcp.test.ts`, `mcp-connections.test.ts`), residual O2 |
| Local providers | `ALLOW_LOCAL_PROVIDER_HOSTS` exact `host:port`, separate from web fetching; job URLs, skills and models cannot select it | Verified (`url-safety.test.ts`, `adapter.test.ts`) |
| Renderer | Chromium requests aborted, fonts inlined, JavaScript disabled, fresh context per job | Verified (`renderer/README.md`, `render.test.ts`) |

### Secrets
- Provider and MCP credentials: AES-256-GCM, random 96-bit nonce, key id in the envelope, AAD bound to the table row (`secrets.ts`, `providerAad`), rotation through `ENCRYPTION_KEYS_PREVIOUS`. Views return only a masked hint (`providers.ts:134`). The adapter never falls back to a key from the server environment (`adapter.ts` `buildModel`). **Verified** (`secrets.test.ts`, `providers.test.ts`).
- The master key lives in the environment, not the database; backups exclude it by design (`scripts/backup.sh`).
- Logs: structured worker logs carry messages only; `safeErrorMessage` (F3) removes ORM parameters. Audit rows hold ids, scopes and counts, not content; the deletion path scrubs audit metadata that mentions a deleted candidate.
- Provider test results store only capability booleans and error kinds.

### Uploads and content sniffing
- 10 MB limit, extension **and** magic-byte check (`evidence-extract.ts` `detectUploadType`), DOCX opened through `readZipSafely` (entry count, size, ratio, traversal and symlink checks, `packages/security/src/archive.ts`), scanned PDFs refused rather than guessed (`evidence.test.ts`, `evidence-extract.test.ts`, `packages/skills/src/archive.test.ts`). Skill ZIPs: 20 MB, same reader. Screenshots: 4 MB, MIME sniffed.
- Downloads are `attachment` with a type from a fixed map, a sanitised filename and `X-Content-Type-Options: nosniff` (`artifacts/[id]/download/route.ts`).

### Headers
`next.config.ts` sends CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `connect-src 'self'`), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` and a restrictive `Permissions-Policy`. Gaps: `script-src` includes `'unsafe-inline'` (O1) and no HSTS is sent by the app (O5).

### Prompt-injection boundaries
Job text, repository content, skill instructions and references, tool output and screenshots enter prompts only through `untrustedBlock` (`domain/src/policy.ts`) after the host policy. Models receive no network or file tool: tools go through the broker with a permission set, a call budget and argument validation (approved external MCP read tools only with consent re-checked on every call), and model output is schema-validated and applied only as a proposal the user accepts. Tests: `runs.test.ts` (broker, injected evidence), `mcp.test.ts` and `mcp-connections.test.ts` (A22 exfiltration), `skills.test.ts`/`audit.test.ts` (A09). Pattern audits of skills are a review gate, not a boundary (stated in `packages/skills/README.md`).

### MCP token scopes
Five scopes (`candidates:read`, `jobs:read`, `documents:read`, `proposals:write`, `render:draft`), tokens require explicit candidate ids and an expiry (default 30 days, maximum 365), at most 50 per workspace, stored hashed, shown once. Tools not covered by a scope are not even listed. Calls are limited to 60 burst / 2 per second per token (`packages/mcp/src/server.ts:366`) and audited with result codes. Browser origins are refused (`http.ts:26`). The server has no tool that approves, applies or exports a final artifact.

## 3. Open items

| # | Item | Why it is open |
|---|---|---|
| O1 | CSP allows `'unsafe-inline'` scripts | Next.js inline bootstrap scripts need a per-request nonce (middleware). Requires a UI-layer change. Mitigated by React escaping, no raw HTML rendering of user text and `<iframe sandbox="">` previews. |
| O2 | DNS rebinding window for provider and MCP connections | The check and the socket resolve DNS separately. Closing it needs a connection-level pinned lookup (undici dispatcher) or an egress proxy. Job/GitHub fetches already pin. |
| O3 | Rate limiters are process-local | Several web instances multiply the limits; `TRUST_PROXY` must only be set behind a proxy that overwrites `X-Forwarded-For`. |
| O4 | `DEMO_MODE=true` is an anonymous owner of the demo workspace | By design for local trials. Anyone who can reach the server can add providers or MCP connections there and spend model budget. Set `DEMO_MODE=false` on any exposed deployment. |
| O5 | No HSTS / TLS in the app | Terminate TLS in a reverse proxy and add HSTS there (DEPLOYMENT.md). |
| O6 | Sessions are never pruned or listed; no "sign out everywhere" | Low risk (hashed tokens, 30-day expiry) but unbounded table growth. |
| O7 | No password change/reset, no multi-user invitation flow | Single private owner model today. |
| O8 | Budget, export and deletion have API and service tests but no UI controls | UI belongs to the frontend track. |
| O9 | Database backups and provider-side retention are outside candidate deletion | Documented in DEPLOYMENT.md and `privacy.ts`. |
