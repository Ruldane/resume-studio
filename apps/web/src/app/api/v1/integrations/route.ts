import { route } from '@/server/api';

/** Facts the integrations screen needs to explain how to connect an external agent. */
export const GET = route(async ({ req, actor, services }) => {
  const [providers, tokens, connections] = await Promise.all([
    services.providers.list(actor),
    services.mcpTokens.list(actor),
    services.mcpConnections.list(actor),
  ]);
  const origin = process.env.APP_BASE_URL?.replace(/\/+$/, '') || new URL(req.url).origin;
  return {
    mcpEndpoint: `${origin}/api/mcp`,
    transport: 'streamable_http',
    internalProviderConfigured: providers.some((p) => p.enabled),
    activeTokens: tokens.filter((t) => t.status === 'active').length,
    connections: connections.length,
  };
});
