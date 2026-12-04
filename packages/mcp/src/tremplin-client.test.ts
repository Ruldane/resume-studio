/**
 * Tremplin client against a real local node:http server: the explicit Host header, bearer token, endpoint policy,
 * Retry-After handling with an injected sleep, tag stripping and result unwrapping.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DomainError } from '@resume-studio/domain';
import { TremplinToolError } from '@resume-studio/services';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTremplinClient, sanitizeTremplinValue, stripUntrustedTags } from './tremplin-client';

const TOKEN = 'tmcp_0123456789abcdefghijklmnopqrstuv';

interface Seen {
  host: string | undefined;
  auth: string | undefined;
  accept: string | undefined;
  body: { method: string; params?: { name?: string; arguments?: unknown } };
}
let server: http.Server;
let port: number;
let seen: Seen[] = [];
/** Scripted answers, consumed in order; the last one repeats. */
let script: Array<(res: http.ServerResponse) => void> = [];
const json = (
  res: http.ServerResponse,
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const toolResult = (payload: unknown) => ({
  jsonrpc: '2.0',
  id: 1,
  result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
});

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      seen.push({
        host: req.headers.host,
        auth: req.headers.authorization,
        accept: req.headers.accept,
        body: JSON.parse(raw || '{}'),
      });
      const step = script.length > 1 ? script.shift()! : script[0]!;
      step(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  seen = [];
  script = [(res) => json(res, toolResult({ ok: true, data: [] }))];
});

const url = () => `http://127.0.0.1:${port}/mcp`;
const target = (extra: Partial<{ hostHeader: string; url: string }> = {}) => ({
  url: url(),
  hostHeader: '127.0.0.1:8000',
  token: TOKEN,
  ...extra,
});
const client = (over: Parameters<typeof createTremplinClient>[0] = {}) =>
  createTremplinClient({ allowedHosts: () => `127.0.0.1:${port}`, ...over });

async function rejects(p: Promise<unknown>) {
  return p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as Error,
  );
}

describe('request', () => {
  it('sends the explicit Host header, the bearer token and JSON-RPC tools/call', async () => {
    await client().callTool(target(), 'skill_transfer_list_proofs', {});
    expect(seen[0]!.host).toBe('127.0.0.1:8000'); // not 127.0.0.1:<port>: the override is honoured
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.accept).toContain('application/json');
    expect(seen[0]!.body).toMatchObject({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'skill_transfer_list_proofs', arguments: {} },
    });
  });

  it('uses the real host when no override is given', async () => {
    await client().callTool({ url: url(), token: TOKEN }, 'x', {});
    expect(seen[0]!.host).toBe(`127.0.0.1:${port}`);
  });

  it('unwraps {ok:true,data} and strips the untrusted-data tags and control characters', async () => {
    script = [
      (res) =>
        json(
          res,
          toolResult({
            ok: true,
            data: {
              title: '<donnee_non_fiable>Ingénieur plateforme</donnee_non_fiable>',
              list: ['<donnee_non_fiable>a\u0000b</donnee_non_fiable>'],
              __proto__: { evil: true },
            },
          }),
        ),
    ];
    const data = (await client().callTool(target(), 'postings_get_posting', {})) as {
      title: string;
      list: string[];
    };
    expect(data.title).toBe('Ingénieur plateforme');
    expect(data.list).toEqual(['ab']);
  });

  it('turns {ok:false,error} into a TremplinToolError without tags', async () => {
    script = [
      (res) =>
        json(
          res,
          toolResult({
            ok: false,
            error: { code: 'gap_not_ready', message: '<donnee_non_fiable>Not ready</donnee_non_fiable>' },
          }),
        ),
    ];
    const e = await rejects(client().callTool(target(), 'gap_plan_missing_skills', {}));
    expect(e).toBeInstanceOf(TremplinToolError);
    expect(e).toMatchObject({ tool: 'gap_plan_missing_skills', code: 'gap_not_ready', message: 'Not ready' });
    script = [(res) => json(res, toolResult({ ok: false, error: 'plain failure' }))];
    expect(await rejects(client().callTool(target(), 'x', {}))).toMatchObject({ message: 'plain failure' });
  });

  it('reads the error Tremplin nests under data ({ok:false,data:{error}})', async () => {
    script = [
      (res) =>
        json(res, {
          jsonrpc: '2.0',
          id: 1,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  data: { error: { code: 'posting_too_short', message: 'Posting too short.', details: {} } },
                  notice: 'n',
                }),
              },
            ],
          },
        }),
    ];
    expect(await rejects(client().callTool(target(), 'postings_write_posting', {}))).toMatchObject({
      code: 'posting_too_short',
      message: 'Posting too short.',
    });
  });

  it('accepts a single-event SSE answer', async () => {
    script = [
      (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: message\ndata: ${JSON.stringify(toolResult({ ok: true, data: { n: 1 } }))}\n\n`);
      },
    ];
    expect(await client().callTool(target(), 'x', {})).toEqual({ n: 1 });
  });

  it('lists tools and the server name (initialize is best effort)', async () => {
    script = [
      (res) =>
        json(res, {
          jsonrpc: '2.0',
          id: 1,
          result: { tools: [{ name: 'a_tool' }, { name: 'bad name!' }, { name: 'b' }] },
        }),
      (res) => json(res, { jsonrpc: '2.0', id: 2, result: { serverInfo: { name: 'Tremplin MCP' } } }),
    ];
    expect(await client().listTools(target())).toEqual({
      serverName: 'Tremplin MCP',
      tools: [{ name: 'a_tool' }, { name: 'b' }],
    });
    script = [
      (res) => json(res, { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'a_tool' }] } }),
      (res) => json(res, {}, 500),
    ];
    expect(await client().listTools(target())).toEqual({ tools: [{ name: 'a_tool' }] });
  });
});

describe('rate limiting', () => {
  it('waits for Retry-After and retries', async () => {
    const waits: number[] = [];
    script = [
      (res) => json(res, { error: 'rate' }, 429, { 'retry-after': '49' }),
      (res) => json(res, toolResult({ ok: true, data: { done: true } })),
    ];
    const out = await client({ sleep: async (ms) => void waits.push(ms) }).callTool(
      target(),
      'postings_write_posting',
      {},
    );
    expect(out).toEqual({ done: true });
    expect(waits).toEqual([49_000]);
    expect(seen).toHaveLength(2);
  });

  it('gives up when the wait would exceed the total cap', async () => {
    script = [(res) => json(res, { error: 'rate' }, 429, { 'retry-after': '90' })];
    const waits: number[] = [];
    const e = await rejects(
      client({ sleep: async (ms) => void waits.push(ms), maxTotalWaitMs: 120_000 }).callTool(
        target(),
        'x',
        {},
      ),
    );
    // 90 s fits once, the second 90 s would exceed the 120 s total.
    expect(waits).toEqual([90_000]);
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe('rate_limited');
    expect(seen).toHaveLength(2);
  });

  it('is bounded by the retry count', async () => {
    script = [(res) => json(res, {}, 429, { 'retry-after': '1' })];
    const e = await rejects(client({ sleep: async () => {}, maxRetries: 2 }).callTool(target(), 'x', {}));
    expect((e as DomainError).code).toBe('rate_limited');
    expect(seen).toHaveLength(3);
  });
});

describe('safety', () => {
  it('refuses an address that is neither public https nor allow-listed, before any request', async () => {
    for (const bad of [
      `http://127.0.0.1:${port + 1}/mcp`, // wrong port
      'http://tremplin.example.org/mcp', // plain http, not listed
      'http://169.254.169.254/latest/meta-data',
      'ftp://127.0.0.1/mcp',
    ]) {
      const e = await rejects(client().callTool(target({ url: bad }), 'x', {}));
      expect(e, bad).toBeInstanceOf(DomainError);
    }
    expect(seen).toHaveLength(0);
  });

  it('refuses a public https name that resolves to a private address (DNS rebinding)', async () => {
    const e = await rejects(
      client({ resolver: async () => [{ address: '10.0.0.7', family: 4 }] }).callTool(
        target({ url: 'https://tremplin.example.org/mcp' }),
        'x',
        {},
      ),
    );
    expect(e).toMatchObject({ code: 'policy_blocked' });
    expect(seen).toHaveLength(0);
  });

  it('only accepts a loopback Host override', async () => {
    for (const bad of [
      'evil.example.org',
      '10.0.0.1:8000',
      '127.0.0.1:8000\r\nX-Evil: 1',
      'localhost.evil.org',
    ]) {
      const e = await rejects(client().callTool(target({ hostHeader: bad }), 'x', {}));
      expect(e, bad).toMatchObject({ code: 'validation_failed' });
    }
    for (const ok of ['localhost:8000', '[::1]:8000', '127.0.0.1']) {
      await client().callTool(target({ hostHeader: ok }), 'x', {});
    }
  });

  it('does not follow redirects', async () => {
    script = [
      (res) => {
        res.writeHead(302, { location: 'http://127.0.0.1:1/steal' });
        res.end();
      },
    ];
    const e = await rejects(client().callTool(target(), 'x', {}));
    expect(e).toMatchObject({ code: 'provider_error' });
    expect(seen).toHaveLength(1);
  });

  it('caps the response size', async () => {
    script = [(res) => json(res, toolResult({ ok: true, data: 'x'.repeat(5_000) }))];
    const e = await rejects(client({ maxBytes: 1_000 }).callTool(target(), 'x', {}));
    expect(e.message).toContain('too much data');
  });

  it('times out on a server that never answers', async () => {
    script = [() => {}];
    const e = await rejects(client({ timeoutMs: 150 }).callTool(target(), 'x', {}));
    expect(e).toMatchObject({ code: 'unavailable' });
  });

  it('never puts the token in an error message', async () => {
    const messages: string[] = [];
    for (const step of [
      (res: http.ServerResponse) => json(res, {}, 401),
      (res: http.ServerResponse) => json(res, { error: 'host_not_allowed' }, 403),
      (res: http.ServerResponse) => json(res, {}, 500),
      (res: http.ServerResponse) => res.end('not json'),
      (res: http.ServerResponse) =>
        json(res, { jsonrpc: '2.0', id: 1, error: { message: `bad ${TOKEN}`.slice(0, 20) } }),
    ]) {
      script = [step];
      messages.push((await rejects(client().callTool(target(), 'x', {}))).message);
    }
    expect(messages[0]).toContain('refused the access token');
    expect(messages[1]).toContain('Host');
    expect(messages.join('\n')).not.toContain(TOKEN);
    const refused = await rejects(
      createTremplinClient({ allowedHosts: () => '127.0.0.1:1' }).callTool(
        { url: 'http://127.0.0.1:1/mcp', token: TOKEN },
        'x',
        {},
      ),
    );
    expect(refused.message).toContain('could not be reached');
    expect(refused.message).not.toContain(TOKEN);
  });
});

describe('sanitising helpers', () => {
  it('strips tags case-insensitively and caps long strings', () => {
    expect(stripUntrustedTags('<DONNEE_NON_FIABLE>x</donnee_non_fiable> y')).toBe('x y');
    expect((sanitizeTremplinValue('a'.repeat(50_000)) as string).length).toBe(20_000);
    expect(sanitizeTremplinValue({ a: { b: [1, null, true] } })).toEqual({ a: { b: [1, null, true] } });
  });
});
