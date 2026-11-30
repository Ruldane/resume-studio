/**
 * MCP client over the official SDK (Streamable HTTP) for external servers the workspace connected (SPEC §15.2).
 * Every outbound request is checked before it leaves: HTTPS + public address (or an administrator-allowlisted local
 * host:port), DNS re-resolved and refused when it points at a private, loopback, link-local or metadata address, and
 * redirects are never followed (so a server cannot bounce the bearer secret to another host).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  isAllowedLocalProviderEndpoint,
  type Resolver,
  resolveAndCheck,
  UnsafeUrlError,
} from '@resume-studio/security';
import {
  assertMcpEndpoint,
  type McpClientPort,
  type McpTarget,
  type McpToolInfo,
} from '@resume-studio/services';

export interface SdkClientOptions {
  /** `host:port` allowlist (defaults to ALLOW_LOCAL_PROVIDER_HOSTS). */
  allowLocalHosts?: () => string | undefined;
  /** Test seams. */
  fetch?: typeof fetch;
  resolver?: Resolver;
}

const MAX_TEXT = 60_000;
const CLIENT_INFO = { name: 'resume-studio', version: '0.1.0' };

export function createSdkMcpClient(opts: SdkClientOptions = {}): McpClientPort {
  const allow = () => opts.allowLocalHosts?.() ?? process.env.ALLOW_LOCAL_PROVIDER_HOSTS;

  /** Same checks for the initial URL and for every request the transport makes. */
  async function guard(raw: string): Promise<void> {
    const url = assertMcpEndpoint(raw, allow());
    if (isAllowedLocalProviderEndpoint(url, allow())) return; // admin-configured trust path, exact host:port
    try {
      await resolveAndCheck(url.hostname, { resolver: opts.resolver });
    } catch (e) {
      if (e instanceof UnsafeUrlError) throw new Error(`Connection refused by network policy: ${e.message}`);
      throw e;
    }
  }

  const guardedFetch: typeof fetch = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    await guard(href);
    return (opts.fetch ?? fetch)(input, { ...init, redirect: 'error' });
  };

  async function withClient<T>(
    target: McpTarget,
    signal: AbortSignal | undefined,
    fn: (c: Client) => Promise<T>,
  ) {
    await guard(target.url);
    const transport = new StreamableHTTPClientTransport(new URL(target.url), {
      fetch: guardedFetch,
      requestInit: {
        redirect: 'error',
        headers: target.secret ? { Authorization: `Bearer ${target.secret}` } : {},
      },
    });
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    await client.connect(transport, { signal });
    try {
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  }

  return {
    async listTools(target, signal) {
      return withClient(target, signal, async (c) => {
        const out: McpToolInfo[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 5; page++) {
          const res = await c.listTools(cursor ? { cursor } : {}, { signal });
          for (const t of res.tools) {
            out.push({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              readOnlyHint: t.annotations?.readOnlyHint,
              destructiveHint: t.annotations?.destructiveHint,
            });
          }
          cursor = res.nextCursor;
          if (!cursor) break;
        }
        return out;
      });
    },

    async callTool(target, name, args, signal) {
      return withClient(target, signal, async (c) => {
        const res = await c.callTool({ name, arguments: args }, undefined, { signal });
        const content = Array.isArray(res.content) ? res.content : [];
        const text = content
          .map((p) =>
            p && p.type === 'text' && typeof p.text === 'string'
              ? p.text
              : `[${String(p?.type ?? 'content')}]`,
          )
          .join('\n')
          .slice(0, MAX_TEXT);
        return { text, isError: res.isError === true };
      });
    },
  };
}
