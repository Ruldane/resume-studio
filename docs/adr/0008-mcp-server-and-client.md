# ADR-0008: MCP server and client

Status: accepted (M5, extended in M6 and M7).

## Decision
- Server: official TypeScript SDK 1.32, Streamable HTTP at `/api/mcp`, stateless (one server per request), JSON responses,
  POST only. Authentication is a bearer token issued by the app (hashed at rest, shown once, explicit candidate list,
  expiry up to 365 days). Scopes: `candidates:read`, `jobs:read`, `documents:read`, `proposals:write`, `render:draft`.
  Ten tools: external agents can read authorized data, submit pending document proposals and render watermarked drafts.
  They cannot approve, apply or export final artifacts. The token actor has a read-only role, so any service method that
  needs write access refuses it even if a tool called it by mistake.
- Client: https only, administrator allowlist for local hosts, DNS check on every request, redirects refused, secret
  encrypted per connection, tools discovered and classified (read or write), nothing enabled by default, private-data
  consent required per connection, write tools never invoked automatically, results treated as untrusted data.
- AI providers and MCP are independent: an external agent can work with no built-in provider key.

## Update 2026-12-01
Two write scopes (`candidates:write`, `profile:write`), ten more tools and an explicit all-candidates token choice were
added; see ADR-0010. The token actor still has the read-only role; write services accept it only with the named scope.

## Update 2026-12-01 (2)
Approval, final export, privacy and every other non-model action are now available over MCP behind explicit scopes (`approve`,
`export:final`, `privacy`, ...); the statement above that tokens "cannot approve, apply or export final artifacts" holds only for
tokens without those scopes. See ADR-0012.

## Not done
The local stdio bridge and sandboxed script runner (P1) are not implemented. No real external client or third-party MCP
server has been connected; tests use the SDK client and a fake server in process. There is no MCP tool for application
answers or cover letters other than through document proposals.
