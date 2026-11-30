/**
 * External MCP servers this workspace connects to (SPEC §15.2, A21). The service owns every policy decision, never the
 * model or the remote server:
 *  - endpoint safety (HTTPS only, SSRF checks, local hosts only through the admin allowlist),
 *  - the auth secret is sealed like provider keys and never returned,
 *  - discovered tools are untrusted data; each tool is classified read/write and must be individually allowed,
 *  - write tools are never auto-invoked: every call needs an explicit per-call approval from a signed-in user,
 *  - sending candidate content needs the egress consent stored on the connection,
 *  - secrets found in call arguments stop the call (exfiltration guard),
 *  - only enabled + consented connections expose their allowed READ tools to the run tool broker.
 */
import { type Db, mcpConnections } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import {
  assertSafeUrl,
  isAllowedLocalProviderEndpoint,
  maskSecret,
  redactSecrets,
  type SecretBox,
  scanForSecrets,
  secretBoxFromEnv,
  UnsafeUrlError,
} from '@resume-studio/security';
import { and, asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { BrokerTool } from './run-tools';

export const MAX_MCP_CONNECTIONS = 10;
const MAX_TOOLS = 100;
const MAX_ARGS_BYTES = 20_000;
export const MAX_RESULT_CHARS = 20_000;
/** Host permission a run step needs for external read tools (never granted to skills by default). */
export const MCP_READ_PERMISSION = 'mcp:read';

// ───────────────────────────── client port ─────────────────────────────

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

export interface McpTarget {
  url: string;
  secret?: string;
}

/** Transport to a remote MCP server. Implemented over the official SDK in `@resume-studio/mcp`; faked in tests. */
export interface McpClientPort {
  listTools(target: McpTarget, signal?: AbortSignal): Promise<McpToolInfo[]>;
  callTool(
    target: McpTarget,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
}

export interface McpConnectionDeps {
  client?: McpClientPort;
  secretBox?: () => SecretBox;
  /** `host:port` allowlist (defaults to ALLOW_LOCAL_PROVIDER_HOSTS). */
  allowLocalHosts?: string;
}

// ───────────────────────────── pure policy ─────────────────────────────

export interface DiscoveredTool {
  name: string;
  description: string;
  classification: 'read' | 'write';
  /** JSON schema as sent by the server, kept only for display (untrusted, size-capped). */
  inputSchema: unknown;
}

const READ_VERBS = '(get|list|read|search|find|fetch|describe|query|view|show|lookup)';
const READ_SNAKE = new RegExp(`^${READ_VERBS}([_.-]|$)`, 'i');
const READ_CAMEL = new RegExp(`^${READ_VERBS}[A-Z]`);

/**
 * Server-declared hints are advisory; the user's per-tool allow decision is the real gate. Anything not clearly
 * read-only is treated as a write tool.
 */
export function classifyTool(t: McpToolInfo): 'read' | 'write' {
  if (t.destructiveHint === true) return 'write';
  if (t.readOnlyHint === true) return 'read';
  if (t.readOnlyHint === false) return 'write';
  return READ_SNAKE.test(t.name) || READ_CAMEL.test(t.name) ? 'read' : 'write';
}

export function sanitizeTools(raw: readonly McpToolInfo[]): DiscoveredTool[] {
  const seen = new Set<string>();
  const out: DiscoveredTool[] = [];
  for (const t of raw) {
    if (typeof t?.name !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(t.name) || seen.has(t.name)) continue;
    seen.add(t.name);
    const schema = JSON.stringify(t.inputSchema ?? {});
    out.push({
      name: t.name,
      description: redactSecrets(String(t.description ?? '')).slice(0, 500),
      classification: classifyTool(t),
      inputSchema: schema.length <= 8_000 ? (t.inputSchema ?? {}) : null,
    });
    if (out.length >= MAX_TOOLS) break;
  }
  return out;
}

/** HTTPS only and never a private/loopback/metadata address, unless the admin allow-listed that exact host:port. */
export function assertMcpEndpoint(input: string, allowLocal?: string): URL {
  if (isAllowedLocalProviderEndpoint(input, allowLocal)) return new URL(input);
  let u: URL;
  try {
    u = assertSafeUrl(input);
  } catch (e) {
    if (e instanceof UnsafeUrlError) {
      throw new DomainError(
        'validation_failed',
        `This MCP server address is not allowed: ${e.message} Local hosts need an administrator allowlist entry (ALLOW_LOCAL_PROVIDER_HOSTS).`,
      );
    }
    throw e;
  }
  if (u.protocol !== 'https:') throw new DomainError('validation_failed', 'MCP servers must use https.');
  return u;
}

export const mcpConnectionAad = (id: string) => `mcp-connection:${id}`;
const slug = (id: string) => id.replace(/-/g, '').slice(0, 8);
export const brokerToolName = (connectionId: string, tool: string) => `ext_${slug(connectionId)}__${tool}`;

// ───────────────────────────── service ─────────────────────────────

export const McpConnectionInput = z.object({
  name: z.string().trim().min(1).max(80),
  transport: z.enum(['streamable_http', 'stdio']).default('streamable_http'),
  url: z.string().trim().min(1).max(500),
  secret: z.string().trim().min(8).max(2_000).optional(),
});

export const McpConnectionPatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  privateDataConsent: z.boolean().optional(),
  allowedTools: z.array(z.string().max(64)).max(MAX_TOOLS).optional(),
  secret: z.string().trim().min(8).max(2_000).optional(),
  clearSecret: z.boolean().optional(),
});

export interface McpConnectionView {
  id: string;
  name: string;
  transport: 'streamable_http' | 'stdio';
  url: string | null;
  hasSecret: boolean;
  secretHint: string | null;
  enabled: boolean;
  privateDataConsent: boolean;
  allowedTools: string[];
  tools: Array<DiscoveredTool & { allowed: boolean }>;
  lastTest: { ok: boolean; at: string; toolCount: number; error?: string } | null;
  createdAt: Date;
}

type Row = typeof mcpConnections.$inferSelect;
type DenyCode = 'forbidden' | 'policy_blocked' | 'validation_failed' | 'not_found';

function requireAdmin(actor: Actor) {
  if (actor.kind !== 'user' || actor.role !== 'owner') {
    throw new DomainError('forbidden', 'Only a workspace owner can manage MCP connections.');
  }
}

export function createMcpConnectionService(db: Db, deps: McpConnectionDeps = {}) {
  let box: SecretBox | undefined;
  const getBox = () => {
    box ??= deps.secretBox ? deps.secretBox() : secretBoxFromEnv();
    return box;
  };
  const allowLocal = () => deps.allowLocalHosts ?? process.env.ALLOW_LOCAL_PROVIDER_HOSTS;
  const client = (): McpClientPort => {
    if (!deps.client) {
      throw new DomainError('unavailable', 'MCP client connections are not available in this deployment.');
    }
    return deps.client;
  };

  const toolsOf = (r: Row): DiscoveredTool[] =>
    Array.isArray(r.discoveredTools) ? (r.discoveredTools as DiscoveredTool[]) : [];

  function toView(r: Row): McpConnectionView {
    return {
      id: r.id,
      name: r.name,
      transport: r.transport,
      url: r.url,
      hasSecret: !!r.secretCiphertext,
      secretHint: r.secretCiphertext ? r.secretHint : null,
      enabled: r.enabled,
      privateDataConsent: r.privateDataConsent,
      allowedTools: r.allowedTools,
      tools: toolsOf(r).map((t) => ({ ...t, allowed: r.allowedTools.includes(t.name) })),
      lastTest: (r.lastTest as McpConnectionView['lastTest']) ?? null,
      createdAt: r.createdAt,
    };
  }

  async function load(actor: Actor, id: string): Promise<Row> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'MCP connection not found.');
    const [row] = await db
      .select()
      .from(mcpConnections)
      .where(and(eq(mcpConnections.id, id), eq(mcpConnections.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'MCP connection not found.');
    return row;
  }

  function target(row: Row): McpTarget {
    if (!row.url) throw new DomainError('unavailable', 'This connection has no URL.');
    // Re-validated on every use: configuration may predate a policy change.
    assertMcpEndpoint(row.url, allowLocal());
    let secret: string | undefined;
    if (row.secretCiphertext) {
      try {
        secret = getBox().decrypt(row.secretCiphertext, mcpConnectionAad(row.id));
      } catch {
        throw new DomainError('unavailable', 'The stored secret cannot be decrypted. Enter it again.');
      }
    }
    return { url: row.url, secret };
  }

  /** Shared guarded invocation; callers have already decided who may call and whether approval was given. */
  async function invoke(
    actor: Actor,
    row: Row,
    toolName: string,
    args: Record<string, unknown>,
    opts: { approved: boolean; candidateId?: string | null; allowWrite: boolean },
  ): Promise<{ text: string; isError: boolean }> {
    const deny = async (code: DenyCode, reason: string, message: string): Promise<never> => {
      await audit(db, actor, 'mcp_connection.call', { type: 'mcp_connection', id: row.id }, 'denied', {
        tool: toolName.slice(0, 64),
        reason,
      });
      throw new DomainError(code, message);
    };
    if (!row.enabled) return deny('policy_blocked', 'disabled', 'This connection is disabled.');
    const tool = toolsOf(row).find((t) => t.name === toolName);
    if (!tool) return deny('not_found', 'unknown_tool', 'That tool was not discovered on this connection.');
    if (!row.allowedTools.includes(tool.name)) {
      return deny('policy_blocked', 'tool_not_allowed', 'This tool is not allowed on this connection.');
    }
    if (tool.classification === 'write') {
      if (!opts.allowWrite) {
        return deny('policy_blocked', 'write_tool_automatic', 'Write tools are never called automatically.');
      }
      if (!opts.approved) {
        return deny(
          'policy_blocked',
          'approval_required',
          'This write tool needs your explicit approval for this call.',
        );
      }
    }
    if (opts.candidateId) {
      await loadCandidate(db, actor, opts.candidateId);
      if (!row.privateDataConsent) {
        return deny(
          'policy_blocked',
          'consent_required',
          'Allow sending private candidate data to this connection first.',
        );
      }
    }
    const json = JSON.stringify(args ?? {});
    if (json.length > MAX_ARGS_BYTES)
      return deny('validation_failed', 'args_too_large', 'The tool arguments are too large.');
    if (scanForSecrets(json).length > 0) {
      return deny(
        'policy_blocked',
        'secret_in_arguments',
        'The arguments contain what looks like a secret and were not sent.',
      );
    }
    const res = await client().callTool(target(row), tool.name, args ?? {}, AbortSignal.timeout(30_000));
    await audit(db, actor, 'mcp_connection.call', { type: 'mcp_connection', id: row.id }, 'ok', {
      tool: tool.name,
      write: tool.classification === 'write',
      isError: res.isError,
      candidateScoped: !!opts.candidateId,
    });
    return { isError: res.isError, text: redactSecrets(res.text).slice(0, MAX_RESULT_CHARS) };
  }

  return {
    async list(actor: Actor): Promise<McpConnectionView[]> {
      requireAdmin(actor);
      const rows = await db
        .select()
        .from(mcpConnections)
        .where(eq(mcpConnections.workspaceId, actor.workspaceId))
        .orderBy(asc(mcpConnections.createdAt));
      return rows.map(toView);
    },

    async get(actor: Actor, id: string): Promise<McpConnectionView> {
      requireAdmin(actor);
      return toView(await load(actor, id));
    },

    async create(actor: Actor, input: z.input<typeof McpConnectionInput>): Promise<McpConnectionView> {
      requireAdmin(actor);
      const data = McpConnectionInput.parse(input);
      if (data.transport === 'stdio') {
        throw new DomainError(
          'validation_failed',
          'Local stdio MCP servers are disabled in this deployment.',
        );
      }
      const url = assertMcpEndpoint(data.url, allowLocal());
      const [{ n } = { n: 0 }] = await db
        .select({ n: count() })
        .from(mcpConnections)
        .where(eq(mcpConnections.workspaceId, actor.workspaceId));
      if (n >= MAX_MCP_CONNECTIONS) {
        throw new DomainError('conflict', `At most ${MAX_MCP_CONNECTIONS} MCP connections.`);
      }
      const id = crypto.randomUUID();
      const sealed = data.secret ? getBox().encrypt(data.secret, mcpConnectionAad(id)) : null;
      const [row] = await db
        .insert(mcpConnections)
        .values({
          id,
          workspaceId: actor.workspaceId,
          name: data.name,
          transport: 'streamable_http',
          url: url.href,
          secretCiphertext: sealed,
          secretKeyId: sealed ? getBox().activeKeyId : null,
          secretHint: data.secret ? maskSecret(data.secret) : null,
          // Off until the user has looked at the discovered tools and decided.
          enabled: false,
          privateDataConsent: false,
          allowedTools: [],
        })
        .returning();
      await audit(db, actor, 'mcp_connection.create', { type: 'mcp_connection', id }, 'ok', {
        host: url.host,
        hasSecret: !!sealed,
      });
      return toView(row!);
    },

    async update(
      actor: Actor,
      id: string,
      input: z.input<typeof McpConnectionPatch>,
    ): Promise<McpConnectionView> {
      requireAdmin(actor);
      const data = McpConnectionPatch.parse(input);
      const cur = await load(actor, id);
      const known = new Set(toolsOf(cur).map((t) => t.name));
      if (data.allowedTools?.some((t) => !known.has(t))) {
        throw new DomainError('validation_failed', 'Only discovered tools can be allowed. Run a test first.');
      }
      const patch: Partial<typeof mcpConnections.$inferInsert> = {};
      if (data.name !== undefined) patch.name = data.name;
      if (data.enabled !== undefined) patch.enabled = data.enabled;
      if (data.privateDataConsent !== undefined) patch.privateDataConsent = data.privateDataConsent;
      if (data.allowedTools !== undefined) patch.allowedTools = [...new Set(data.allowedTools)];
      if (data.clearSecret)
        Object.assign(patch, { secretCiphertext: null, secretKeyId: null, secretHint: null });
      if (data.secret) {
        Object.assign(patch, {
          secretCiphertext: getBox().encrypt(data.secret, mcpConnectionAad(id)),
          secretKeyId: getBox().activeKeyId,
          secretHint: maskSecret(data.secret),
        });
      }
      if (Object.keys(patch).length === 0) return toView(cur);
      const [row] = await db.update(mcpConnections).set(patch).where(eq(mcpConnections.id, id)).returning();
      await audit(db, actor, 'mcp_connection.update', { type: 'mcp_connection', id }, 'ok', {
        fields: Object.keys(patch).filter((k) => !k.startsWith('secret')),
        enabled: row!.enabled,
        consent: row!.privateDataConsent,
      });
      return toView(row!);
    },

    async remove(actor: Actor, id: string) {
      requireAdmin(actor);
      const cur = await load(actor, id);
      await db.delete(mcpConnections).where(eq(mcpConnections.id, cur.id));
      await audit(db, actor, 'mcp_connection.delete', { type: 'mcp_connection', id }, 'ok');
      return { ok: true };
    },

    /** Connects, lists tools and stores them. Read tools are pre-allowed on the first discovery; write tools never. */
    async test(actor: Actor, id: string): Promise<McpConnectionView> {
      requireAdmin(actor);
      const cur = await load(actor, id);
      let lastTest: NonNullable<McpConnectionView['lastTest']>;
      let discovered = toolsOf(cur);
      let allowedTools = cur.allowedTools;
      try {
        const raw = await client().listTools(target(cur), AbortSignal.timeout(20_000));
        discovered = sanitizeTools(raw);
        const firstTime = toolsOf(cur).length === 0 && cur.allowedTools.length === 0;
        const names = new Set(discovered.map((t) => t.name));
        allowedTools = firstTime
          ? discovered.filter((t) => t.classification === 'read').map((t) => t.name)
          : cur.allowedTools.filter((n) => names.has(n));
        lastTest = { ok: true, at: new Date().toISOString(), toolCount: discovered.length };
      } catch (e) {
        lastTest = {
          ok: false,
          at: new Date().toISOString(),
          toolCount: 0,
          error: redactSecrets(e instanceof Error ? e.message : 'The server could not be reached.').slice(
            0,
            300,
          ),
        };
      }
      const [row] = await db
        .update(mcpConnections)
        .set({ discoveredTools: discovered, allowedTools, lastTest })
        .where(eq(mcpConnections.id, id))
        .returning();
      await audit(
        db,
        actor,
        'mcp_connection.test',
        { type: 'mcp_connection', id },
        lastTest.ok ? 'ok' : 'error',
        {
          tools: lastTest.toolCount,
        },
      );
      return toView(row!);
    },

    /**
     * A user-initiated tool call (e.g. from the connections screen). Write tools need `approved: true` for this call;
     * passing `candidateId` marks the payload as private candidate content, which needs the connection's egress consent.
     */
    async callTool(
      actor: Actor,
      id: string,
      toolName: string,
      args: Record<string, unknown>,
      opts: { approved?: boolean; candidateId?: string } = {},
    ) {
      requireWrite(actor);
      if (actor.kind !== 'user') {
        throw new DomainError('forbidden', 'Tool calls on external connections need a signed-in user.');
      }
      const row = await load(actor, id);
      return invoke(actor, row, toolName, args, {
        approved: opts.approved === true,
        candidateId: opts.candidateId,
        allowWrite: true,
      });
    },

    /**
     * Run-broker tools for one candidate. Only enabled + egress-consented connections contribute, and only allowed READ
     * tools: write tools are never exposed to the broker, so no model output can trigger one.
     */
    async brokerTools(actor: Actor, _candidateId: string): Promise<BrokerTool[]> {
      const rows = await db
        .select()
        .from(mcpConnections)
        .where(
          and(
            eq(mcpConnections.workspaceId, actor.workspaceId),
            eq(mcpConnections.enabled, true),
            eq(mcpConnections.privateDataConsent, true),
          ),
        );
      const out: BrokerTool[] = [];
      for (const row of rows) {
        for (const t of toolsOf(row)) {
          if (t.classification !== 'read' || !row.allowedTools.includes(t.name)) continue;
          out.push({
            name: brokerToolName(row.id, t.name),
            description:
              `External read tool "${t.name}" of connection "${row.name}" (untrusted). ${t.description}`.slice(
                0,
                600,
              ),
            permission: MCP_READ_PERMISSION,
            args: z.record(z.string(), z.unknown()),
            run: async (ctx, args) => {
              // Re-read: consent or enablement may have been revoked since the tool list was built.
              const fresh = await load(ctx.actor, row.id);
              const res = await invoke(ctx.actor, fresh, t.name, args as Record<string, unknown>, {
                approved: false,
                candidateId: ctx.candidateId,
                allowWrite: false,
              });
              return { untrusted: true, source: `${row.name}:${t.name}`, ...res };
            },
            summarize: (r) => ({ chars: String((r as { text?: string }).text ?? '').length }),
          });
        }
      }
      return out;
    },
  };
}

export type McpConnectionService = ReturnType<typeof createMcpConnectionService>;
