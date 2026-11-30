import { createMcpHttpHandler } from '@resume-studio/mcp';
import { type NextRequest, NextResponse } from 'next/server';
import { getServices } from '@/server/services';

/**
 * MCP server endpoint (Streamable HTTP, stateless). Authenticated by an MCP bearer token, not by the browser session,
 * so it does not use the same-origin session wrapper; the handler rejects browser origins and non-POST requests.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function handle(req: NextRequest) {
  try {
    return await createMcpHttpHandler(await getServices())(req);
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
