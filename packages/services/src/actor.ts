import { DomainError } from '@resume-studio/domain';

export type Role = 'owner' | 'editor' | 'viewer';

/**
 * The authenticated principal for a service call. Every service method takes an Actor and enforces
 * workspace membership, role and (optionally) a candidate allowlist — independently of any model output.
 */
export interface Actor {
  kind: 'user' | 'mcp_token' | 'system';
  id: string;
  workspaceId: string;
  role: Role;
  /** null = all candidates in the workspace; otherwise only these ids (MCP tokens). */
  candidateScope: string[] | null;
  /** Fine-grained scopes for MCP tokens; users get ['*']. */
  scopes: string[];
  /** MCP tokens: the token label, recorded in audit entries as "via MCP token <label>". */
  label?: string;
}

export function requireWrite(actor: Actor) {
  if (actor.role === 'viewer') throw new DomainError('forbidden', 'This account has read-only access.');
}

/**
 * Write gate for services that external agents may call. MCP token actors always carry the read-only role, so a tool
 * that forgot a scope check can never write; these services accept a token only when it holds the named scope.
 */
export function requireWriteOrScope(actor: Actor, scope: string) {
  if (actor.kind === 'mcp_token') return requireScope(actor, scope);
  requireWrite(actor);
}

/**
 * Like `requireWriteOrScope` for services reached through more than one MCP scope (for example a radar import creates
 * a job, so it is allowed with `radar:write` as well as `applications:write`). Users still need the write role.
 */
export function requireWriteOrAnyScope(actor: Actor, scopes: readonly string[]) {
  if (actor.kind === 'mcp_token') {
    if (actor.scopes.includes('*') || scopes.some((s) => actor.scopes.includes(s))) return;
    throw new DomainError('forbidden', `Missing scope ${scopes.join(' or ')}.`);
  }
  requireWrite(actor);
}

/**
 * Gate for actions that a signed-in user does by right (approvals, privacy actions) and that an MCP token may do only
 * when it holds the named scope. Users must hold the write role (and, with `ownerOnly`, be the owner).
 */
export function requireUserOrScope(actor: Actor, scope: string, opts: { ownerOnly?: boolean } = {}) {
  if (actor.kind === 'mcp_token') return requireScope(actor, scope);
  // The system actor (seeding, workers) is trusted code; people and tokens are the ones gated here.
  if (actor.kind === 'system') return;
  if (actor.kind !== 'user') throw new DomainError('forbidden', 'Only a signed-in user can do this.');
  if (opts.ownerOnly) {
    if (actor.role !== 'owner') throw new DomainError('forbidden', 'Only a workspace owner can do this.');
  } else requireWrite(actor);
}

/** True for users with the write role and for tokens that hold the `approve` scope (e.g. confirming a sensitive fact). */
export function canApprove(actor: Actor) {
  if (actor.kind === 'mcp_token') return actor.scopes.includes('*') || actor.scopes.includes('approve');
  return actor.kind === 'user' && actor.role !== 'viewer';
}

export function requireScope(actor: Actor, scope: string) {
  if (actor.scopes.includes('*') || actor.scopes.includes(scope)) return;
  throw new DomainError('forbidden', `Missing scope ${scope}.`);
}

export function candidateInScope(actor: Actor, candidateId: string) {
  return actor.candidateScope === null || actor.candidateScope.includes(candidateId);
}

export function systemActor(workspaceId: string): Actor {
  return { kind: 'system', id: 'system', workspaceId, role: 'owner', candidateScope: null, scopes: ['*'] };
}
