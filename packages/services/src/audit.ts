import { auditEvents, type DbOrTx } from '@resume-studio/db';
import type { Actor } from './actor';

export async function audit(
  db: DbOrTx,
  actor: Actor,
  action: string,
  target: { type?: string; id?: string } = {},
  result: 'ok' | 'denied' | 'error' = 'ok',
  meta: Record<string, unknown> = {},
) {
  await db.insert(auditEvents).values({
    workspaceId: actor.workspaceId,
    actorType: actor.kind === 'mcp_token' ? 'mcp_token' : actor.kind === 'system' ? 'system' : 'user',
    actorId: actor.id,
    action,
    targetType: target.type ?? null,
    targetId: target.id ?? null,
    result,
    meta: actor.kind === 'mcp_token' && actor.label ? { via: `MCP token ${actor.label}`, ...meta } : meta,
  });
}
