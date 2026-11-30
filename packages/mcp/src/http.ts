/**
 * Streamable HTTP endpoint for the MCP server (stateless: one server + transport per request, JSON responses).
 * Authentication is a bearer token in the Authorization header only (never the query string). Tokens are opaque and
 * issued by this app, so the audience is always this app and nothing is ever passed through to another service.
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Services } from '@resume-studio/services';
import { createMcpServerFor } from './server';

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

function rpcError(status: number, code: number, message: string, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.get('authorization');
  const m = h ? /^Bearer\s+([A-Za-z0-9_\-.~+/=]{8,200})$/.exec(h.trim()) : null;
  return m ? (m[1] as string) : null;
}

/** Browsers send Origin; an MCP agent does not. Refuse cross-origin browser calls (DNS-rebinding defence). */
function originAllowed(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get('host');
  } catch {
    return false;
  }
}

export function createMcpHttpHandler(services: Services) {
  return async (req: Request): Promise<Response> => {
    if (!originAllowed(req)) return rpcError(403, -32000, 'Cross-origin requests are not allowed.');
    if (req.method !== 'POST') {
      // Stateless server: no SSE stream to open and no session to terminate.
      return rpcError(405, -32000, 'Use POST with a JSON-RPC message.', { allow: 'POST' });
    }
    const token = bearerToken(req);
    const auth = token ? await services.mcpTokens.authenticate(token) : null;
    if (!auth) {
      return rpcError(401, -32001, 'A valid MCP token is required.', {
        'www-authenticate': 'Bearer realm="resume-studio"',
      });
    }
    const server = createMcpServerFor(auth.actor, services);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const res = await transport.handleRequest(req);
      res.headers.set('cache-control', 'no-store');
      return res;
    } finally {
      void server.close().catch(() => {});
    }
  };
}
