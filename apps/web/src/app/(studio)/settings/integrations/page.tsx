import {
  MCP_SCOPE_GROUP_LABELS,
  MCP_SCOPE_LABELS,
  MCP_SCOPES,
  MCP_WRITE_SCOPES,
  scopeGroup,
} from '@resume-studio/services';
import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { SettingsNav } from '../settings-nav';
import { ConnectionManager, type ConnectionRow } from './connection-manager';
import { TokenManager, type TokenRow } from './token-manager';
import { TremplinSection } from './tremplin-card';

export const metadata: Metadata = { title: 'Integrations' };
export const dynamic = 'force-dynamic';

export default async function IntegrationsPage() {
  const { actor, services, candidates, current } = await getStudioContext();
  const canManage = actor.kind === 'user' && actor.role === 'owner';
  const [tokens, connections, providers] = canManage
    ? await Promise.all([
        services.mcpTokens.list(actor),
        services.mcpConnections.list(actor),
        services.providers.list(actor),
      ])
    : [[], [], []];
  const tokenRows: TokenRow[] = tokens.map((t) => ({
    id: t.id,
    label: t.label,
    prefix: t.prefix,
    scopes: t.scopes,
    candidateIds: t.candidateIds,
    allCandidates: t.allCandidates,
    status: t.status,
    expiresAt: t.expiresAt?.toISOString() ?? null,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  }));
  const connectionRows: ConnectionRow[] = connections.map((c) => ({
    ...c,
    createdAt: c.createdAt.toISOString(),
  }));
  const origin = process.env.APP_BASE_URL?.replace(/\/+$/, '') || 'http://127.0.0.1:3000';
  const hasProvider = providers.some((p) => p.enabled);

  return (
    <div className="page">
      <Crumbs items={[{ label: 'Settings' }, { label: 'Integrations' }]} />
      <PageHeader
        rule={false}
        eyebrow="Connections"
        title="Integrations"
        lede="Two independent directions, both separate from AI providers. External agents can read what you authorize, submit proposals and, with the write permissions, create candidates and fill in their profile; this app can read from external MCP servers you approve. Neither direction can approve a document, export a final file or contact an employer."
      />
      <SettingsNav />
      <div className="mt-5 grid gap-3">
        {actor.isDemo && (
          <Note tone="info" title="Demo workspace">
            Demo candidates are synthetic. Do not connect real private repositories or services to the demo.
          </Note>
        )}
        {!canManage && (
          <Note tone="warning" title="Read-only">
            Only the workspace owner can create tokens or connect servers.
          </Note>
        )}
        {canManage && !hasProvider && (
          <Note tone="info" title="No AI provider needed">
            An external agent does the reasoning on its own side and calls this app to submit proposals. Add a
            provider under Settings only if you also want the built-in copilot.
          </Note>
        )}
      </div>
      {canManage && (
        <>
          <TokenManager
            endpoint={`${origin}/api/mcp`}
            tokens={tokenRows}
            candidates={candidates.map((c) => ({ id: c.id, name: c.displayName }))}
            scopes={MCP_SCOPES.map((s) => ({
              id: s,
              label: MCP_SCOPE_LABELS[s],
              write: MCP_WRITE_SCOPES.includes(s),
              group: scopeGroup(s),
            }))}
            groups={MCP_SCOPE_GROUP_LABELS}
          />
          <ConnectionManager connections={connectionRows} />
          <TremplinSection
            candidateId={current?.id ?? null}
            candidateName={current?.displayName ?? null}
            canWrite={actor.role !== 'viewer'}
          />
        </>
      )}
    </div>
  );
}
