/**
 * Bearer tokens for external agents calling this app's MCP server (SPEC §15.1, A20).
 * Only a SHA-256 hash is stored; the plaintext is returned once at creation. A token is bound to one workspace, an
 * explicit candidate allowlist, a scope list and an expiry. Every request re-reads the row, so revocation is immediate.
 */
import { auditEvents, type Db, mcpTokens } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import {
  generateMcpToken,
  hashToken,
  MCP_TOKEN_PREFIX,
  tokenPrefix,
  verifyToken,
} from '@resume-studio/security';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';

export const MCP_SCOPES = [
  'candidates:read',
  'jobs:read',
  'documents:read',
  'proposals:write',
  'render:draft',
  'candidates:write',
  'profile:write',
  'workspace:read',
  'applications:write',
  'evidence:write',
  'documents:write',
  'radar:write',
  'skills:write',
  'workflows:write',
  'approve',
  'export:final',
  'privacy',
  'ai:run',
  'model:work',
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_SCOPE_LABELS: Record<McpScope, string> = {
  'candidates:read': 'Read candidate profiles and confirmed evidence claims',
  'jobs:read': 'Read applications and job requirements',
  'documents:read': 'Read resumes and letters (drafts)',
  'proposals:write': 'Submit pending proposals (never applied automatically)',
  'render:draft': 'Render watermarked draft previews',
  'candidates:write': 'Create candidates and edit their basics (name, headline, location, language)',
  'profile:write':
    'Read and edit the candidate profile (experience, skills, links...) and import evidence from GitHub or pasted text. Facts the agent adds are recorded as confirmed statements of the candidate',
  'workspace:read': 'Read the model budget and usage, the skills registry and workflows (no candidate data)',
  'applications:write':
    'Import job postings, create and delete applications, change their status (including "applied", which only records what you did; nothing is ever sent to an employer), edit notes, requirements and application questions, and save answers (sensitive answers still need approval)',
  'evidence:write':
    'Import resumes and LinkedIn exports as evidence, edit or add claims, and record spoken interviews and their transcripts. New claims stay proposed until approved',
  'documents:write':
    'Create master and tailored resumes and letters, edit them directly, save or restore versions, change the design, and export DRAFT files',
  'radar:write':
    'Create and edit radar sets, import postings in bulk, and create an application from a radar job',
  'skills:write':
    'Import, create and edit skills (never runs scripts; imported skills stay disabled until approved)',
  'workflows:write':
    'Create workflows and save new versions of them (a saved version does not run until it is activated, which needs approval)',
  approve:
    'APPROVE on your behalf: accept or reject document proposals, confirm or reject evidence claims, confirm sensitive answers, approve answers, resumes and letters, enable skills, change the permissions a skill version gets, and activate a workflow version',
  'export:final':
    'Export FINAL resumes and letters and build the employer packet from approved versions (blocked by the same checks as the app)',
  privacy: 'Export all data of a candidate and permanently delete a candidate (two steps, typed name)',
  'ai:run':
    'Start AI features the same way the app does: tailoring runs, reviews, the offer advisor, cover letters, application answers, the interview simulator, interview prep, fact extraction and the skill builder. Results stay drafts and pending proposals',
  'model:work':
    'Act as the model: read pending model tasks (prompts include candidate data) and submit outputs. Resume Studio validates every output like an API answer; with this, Claude Code or Codex does the reasoning and no API budget is spent',
};

export type McpScopeGroup = 'read' | 'changes' | 'approval' | 'privacy';

export const MCP_SCOPE_GROUP_LABELS: Record<McpScopeGroup, string> = {
  read: 'Read only',
  changes: 'Changes data',
  approval: 'Approvals and final output',
  privacy: 'Privacy',
};

const SCOPE_GROUPS: Partial<Record<McpScope, McpScopeGroup>> = {
  'candidates:read': 'read',
  'jobs:read': 'read',
  'documents:read': 'read',
  'workspace:read': 'read',
  approve: 'approval',
  'export:final': 'approval',
  privacy: 'privacy',
};

/** Where a scope appears in the token manager. Anything not listed above changes data. */
export const scopeGroup = (s: McpScope): McpScopeGroup => SCOPE_GROUPS[s] ?? 'changes';

/** Scopes that change data. Shown with a warning in the token manager. */
export const MCP_WRITE_SCOPES: readonly McpScope[] = MCP_SCOPES.filter(
  (s) => scopeGroup(s) !== 'read' && s !== 'proposals:write' && s !== 'render:draft',
);

export const MAX_MCP_TOKENS_PER_WORKSPACE = 50;
const TOUCH_INTERVAL_MS = 30_000;

export const McpTokenInput = z
  .object({
    label: z.string().trim().min(1).max(80),
    scopes: z.array(z.enum(MCP_SCOPES)).min(1).max(MCP_SCOPES.length),
    /** Explicit candidate ids; a token never defaults to "all candidates". */
    candidateIds: z.array(z.uuid()).max(50).default([]),
    /**
     * Explicit opt-in: every candidate of this workspace, including ones created later (the actor gets
     * candidateScope = null). Required to let an agent create candidates. Works in a workspace with no candidate yet.
     */
    allCandidates: z.boolean().default(false),
    expiresInDays: z.number().int().min(1).max(365).default(30),
  })
  .refine((v) => v.allCandidates || v.candidateIds.length > 0, {
    path: ['candidateIds'],
    message: 'Choose at least one candidate, or choose "All candidates in this workspace".',
  });

export interface McpTokenView {
  id: string;
  label: string;
  /** Non-secret identifier ("rs_mcp_ab12"). */
  prefix: string;
  scopes: string[];
  candidateIds: string[];
  /** True when the token covers every candidate of the workspace, including future ones. */
  allCandidates: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  status: 'active' | 'expired' | 'revoked';
}

type Row = typeof mcpTokens.$inferSelect;

function requireOwner(actor: Actor) {
  if (actor.kind !== 'user' || actor.role !== 'owner') {
    throw new DomainError('forbidden', 'Only a workspace owner can manage MCP tokens.');
  }
}

export function createMcpTokenService(db: Db, opts: { now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());

  function toView(r: Row): McpTokenView {
    const status = r.revokedAt ? 'revoked' : r.expiresAt && r.expiresAt <= now() ? 'expired' : 'active';
    return {
      id: r.id,
      label: r.label,
      prefix: r.tokenPrefix,
      scopes: r.scopes,
      candidateIds: r.candidateIds,
      allCandidates: r.allCandidates,
      expiresAt: r.expiresAt,
      revokedAt: r.revokedAt,
      lastUsedAt: r.lastUsedAt,
      createdAt: r.createdAt,
      status,
    };
  }

  function tokenActor(r: Row): Actor {
    return {
      kind: 'mcp_token',
      id: r.id,
      workspaceId: r.workspaceId,
      // Read-only role: any service method that demands write access refuses this actor even if a tool called it by mistake.
      role: 'viewer',
      candidateScope: r.allCandidates ? null : r.candidateIds,
      scopes: r.scopes,
      label: r.label,
    };
  }

  return {
    async create(actor: Actor, input: z.input<typeof McpTokenInput>) {
      requireOwner(actor);
      const data = McpTokenInput.parse(input);
      const candidateIds = data.allCandidates ? [] : [...new Set(data.candidateIds)];
      for (const id of candidateIds) await loadCandidate(db, actor, id); // 404s for foreign or out-of-scope ids
      const existing = await db
        .select({ id: mcpTokens.id })
        .from(mcpTokens)
        .where(eq(mcpTokens.workspaceId, actor.workspaceId));
      if (existing.length >= MAX_MCP_TOKENS_PER_WORKSPACE) {
        throw new DomainError(
          'conflict',
          `At most ${MAX_MCP_TOKENS_PER_WORKSPACE} MCP tokens per workspace. Delete old ones first.`,
        );
      }
      const issued = generateMcpToken();
      const [row] = await db
        .insert(mcpTokens)
        .values({
          workspaceId: actor.workspaceId,
          label: data.label,
          tokenHash: issued.hash,
          tokenPrefix: tokenPrefix(issued.token, MCP_TOKEN_PREFIX),
          scopes: [...new Set(data.scopes)],
          candidateIds,
          allCandidates: data.allCandidates,
          expiresAt: new Date(now().getTime() + data.expiresInDays * 86_400_000),
        })
        .returning();
      await audit(db, actor, 'mcp_token.create', { type: 'mcp_token', id: row!.id }, 'ok', {
        scopes: row!.scopes,
        candidates: data.allCandidates ? 'all' : candidateIds.length,
      });
      // The plaintext leaves this function exactly once and is never stored.
      return { token: issued.token, view: toView(row!) };
    },

    async list(actor: Actor): Promise<McpTokenView[]> {
      requireOwner(actor);
      const rows = await db
        .select()
        .from(mcpTokens)
        .where(eq(mcpTokens.workspaceId, actor.workspaceId))
        .orderBy(desc(mcpTokens.createdAt));
      return rows.map(toView);
    },

    async revoke(actor: Actor, id: string): Promise<McpTokenView> {
      requireOwner(actor);
      if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Token not found.');
      const [row] = await db
        .select()
        .from(mcpTokens)
        .where(and(eq(mcpTokens.id, id), eq(mcpTokens.workspaceId, actor.workspaceId)));
      if (!row) throw new DomainError('not_found', 'Token not found.');
      if (row.revokedAt) return toView(row);
      const [upd] = await db
        .update(mcpTokens)
        .set({ revokedAt: now() })
        .where(eq(mcpTokens.id, id))
        .returning();
      await audit(db, actor, 'mcp_token.revoke', { type: 'mcp_token', id }, 'ok');
      return toView(upd!);
    },

    /** Result of an earlier `propose_*` call made by this token with the same idempotency key, if any. */
    async findReplay(actor: Actor, key: string): Promise<Record<string, unknown> | null> {
      const [hit] = await db
        .select({ meta: auditEvents.meta })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, actor.workspaceId),
            eq(auditEvents.actorId, actor.id),
            eq(auditEvents.action, 'mcp.propose'),
            sql`${auditEvents.meta}->>'idempotencyKey' = ${key}`,
          ),
        )
        .limit(1);
      const result = (hit?.meta as { result?: Record<string, unknown> } | undefined)?.result;
      return result ?? null;
    },

    /**
     * Resolves a presented bearer token to a scoped actor, or null. Reads the database on every call so a revoked or
     * expired token stops working immediately. Never throws for a bad token (the caller answers 401).
     */
    async authenticate(raw: string | null | undefined): Promise<{ actor: Actor; tokenId: string } | null> {
      if (!raw || raw.length > 200 || !raw.startsWith(MCP_TOKEN_PREFIX)) return null;
      const [row] = await db
        .select()
        .from(mcpTokens)
        .where(eq(mcpTokens.tokenHash, hashToken(raw)));
      if (!row || !verifyToken(raw, row.tokenHash)) return null;
      const actor = tokenActor(row);
      if (row.revokedAt || (row.expiresAt && row.expiresAt <= now())) {
        await audit(db, actor, 'mcp.auth', { type: 'mcp_token', id: row.id }, 'denied', {
          reason: row.revokedAt ? 'revoked' : 'expired',
        });
        return null;
      }
      if (!row.lastUsedAt || now().getTime() - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
        await db.update(mcpTokens).set({ lastUsedAt: now() }).where(eq(mcpTokens.id, row.id));
      }
      return { actor, tokenId: row.id };
    },
  };
}

export type McpTokenService = ReturnType<typeof createMcpTokenService>;
