import { readJson, route } from '@/server/api';

/** A user-initiated tool call. Write tools need `approved: true` in this very request; candidate content needs consent. */
export const POST = route(async ({ req, actor, services, params }) => {
  const body = (await readJson(req)) as {
    tool?: string;
    args?: Record<string, unknown>;
    approved?: boolean;
    candidateId?: string;
  };
  return services.mcpConnections.callTool(actor, params.id!, String(body.tool ?? ''), body.args ?? {}, {
    approved: body.approved === true,
    candidateId: body.candidateId,
  });
});
