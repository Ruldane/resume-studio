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
}

export function requireWrite(actor: Actor) {
  if (actor.role === 'viewer') throw new DomainError('forbidden', 'This account has read-only access.');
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
