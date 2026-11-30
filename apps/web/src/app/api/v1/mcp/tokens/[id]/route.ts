import { route } from '@/server/api';

/** Revokes the token; the next MCP call with it is denied. */
export const DELETE = route(async ({ actor, services, params }) =>
  services.mcpTokens.revoke(actor, params.id!),
);
