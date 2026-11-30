import { createMcpHttpHandler } from '@resume-studio/mcp';
import { createRouteLimiters } from '@resume-studio/security';
import { type NextRequest, NextResponse } from 'next/server';
import { clientKey } from '@/server/http-guards';
import { getServices } from '@/server/services';

/**
 * MCP server endpoint (Streamable HTTP, stateless). Authenticated by an MCP bearer token, not by the browser session,
 * so it does not use the same-origin session wrapper; the handler rejects browser origins and non-POST requests.
 * Repeated failed authentication from one client is throttled (`mcp_auth_failure` policy) before any token lookup.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const limiters = createRouteLimiters();

async function handle(req: NextRequest) {
  const key = clientKey(req);
  if (!limiters.peek('mcp_auth_failure', key)) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        error: { code: -32029, message: 'Too many failed authentication attempts.' },
        id: null,
      },
      { status: 429, headers: { 'retry-after': '30', 'cache-control': 'no-store' } },
    );
  }
  try {
    const res = await createMcpHttpHandler(await getServices())(req);
    if (res.status === 401) limiters.take('mcp_auth_failure', key);
    return res;
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error.' }, id: null },
      { status: 500 },
    );
  }
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
