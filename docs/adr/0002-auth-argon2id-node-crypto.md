# ADR-0002: Authentication with node:crypto Argon2id and opaque sessions

Status: accepted (M1).

## Context
SPEC §4.1 suggests a maintained auth library (for example Better Auth) or Argon2id with a secure session cookie, a single
private workspace by default and no publicly exposed signup.

## Decision
- Local email and password. Hashing is Argon2id through Node 24's built-in `crypto.argon2` (m=19 MiB, t=2, p=1, PHC
  string). Native addons can be blocked by application-control policies on developer machines, and a third-party
  dependency adds no capability here. Hashes that demand more than 256 MiB are refused.
- Sessions are random 256-bit opaque tokens in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` for https base URLs). Only
  the SHA-256 is stored; 30-day expiry; logout deletes the row.
- First-run `/setup` creates the single private owner, optionally guarded by `BOOTSTRAP_TOKEN`. A separate synthetic demo
  workspace can be entered when `DEMO_MODE=true`.
- Roles: owner, editor, viewer. MCP tokens are a separate actor kind (`mcp_token`) mapped to a read-only role.
- CSRF defence: `SameSite=Lax` plus an Origin / `Sec-Fetch-Site` check on state-changing routes. Sign-in throttling per
  account and per client (M7).

## Consequences
- No OAuth, SSO, password reset, MFA or multi-user invitation. They are listed in NEXT_STEPS.
- Moving to a library later is possible because every route resolves a session into the same `Actor`.
