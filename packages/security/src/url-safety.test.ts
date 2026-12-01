import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertSafeUrl,
  FetchLimitError,
  isAllowedLocalProviderEndpoint,
  isLocalNetworkAddress,
  isPublicAddress,
  parseHostPortAllowlist,
  type ResolvedAddress,
  resolveAndCheck,
  safeFetch,
  UnsafeUrlError,
} from './url-safety';

const staticResolver =
  (map: Record<string, string[]>) =>
  async (hostname: string): Promise<ResolvedAddress[]> => {
    const list = map[hostname];
    if (!list) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '169.254.0.1',
    '100.64.0.1',
    '100.127.255.255',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    'fe80::1%eth0',
    'not-an-ip',
  ])('blocks %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe('assertSafeUrl', () => {
  it('normalizes and accepts public http(s) URLs', () => {
    const u = assertSafeUrl('HTTPS://Example.COM:443/jobs/1?ref=a#apply');
    expect(u.href).toBe('https://example.com/jobs/1?ref=a');
    expect(assertSafeUrl('http://example.com/').protocol).toBe('http:');
  });

  it.each([
    'ftp://example.com/file',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
    'gopher://example.com',
    'not a url',
    '',
  ])('rejects non-http(s) or invalid URL %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(UnsafeUrlError);
  });

  it('rejects credentials in URL', () => {
    expect(() => assertSafeUrl('https://user:pass@example.com/')).toThrow(/credentials/i);
    expect(() => assertSafeUrl('https://user@example.com/')).toThrow(UnsafeUrlError);
  });

  it('rejects disallowed ports unless configured', () => {
    expect(() => assertSafeUrl('http://example.com:8080/')).toThrow(/port/i);
    expect(() => assertSafeUrl('https://example.com:22/')).toThrow(UnsafeUrlError);
    expect(assertSafeUrl('http://example.com:8080/', { allowedPorts: [8080] }).port).toBe('8080');
  });

  it.each([
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.16.5.4/',
    'http://192.168.0.10/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.1.1/',
    'http://0.0.0.0/',
    'http://224.0.0.1/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://127.1/',
    'http://017700000001/',
    'http://localhost/',
    'http://LOCALHOST./',
    'http://api.localhost/',
    'http://metadata.google.internal/',
  ])('blocks internal target %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(UnsafeUrlError);
  });

  it('produces safe error messages that do not echo the full URL', () => {
    try {
      assertSafeUrl('http://10.0.0.1/?token=abc123secret');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(UnsafeUrlError);
      expect((err as Error).message).not.toContain('abc123secret');
      expect((err as UnsafeUrlError).code).toBe('blocked_address');
    }
  });
});

describe('resolveAndCheck', () => {
  it('accepts hostnames that resolve only to public addresses', async () => {
    const res = await resolveAndCheck('jobs.example', {
      resolver: staticResolver({ 'jobs.example': ['93.184.216.34', '2606:4700:4700::1111'] }),
    });
    expect(res.map((r) => r.address)).toEqual(['93.184.216.34', '2606:4700:4700::1111']);
  });

  it.each([
    ['loopback', '127.0.0.1'],
    ['private 10/8', '10.0.0.5'],
    ['private 172.16/12', '172.20.1.1'],
    ['private 192.168/16', '192.168.10.1'],
    ['cloud metadata', '169.254.169.254'],
    ['CGNAT', '100.64.0.10'],
    ['multicast', '239.1.1.1'],
    ['unspecified', '0.0.0.0'],
    ['IPv6 loopback', '::1'],
    ['IPv6 ULA', 'fd00::1'],
    ['IPv6 link-local', 'fe80::abcd'],
    ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
  ])('rejects hostname resolving to %s', async (_label, ip) => {
    await expect(
      resolveAndCheck('evil.example', { resolver: staticResolver({ 'evil.example': [ip] }) }),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it('rejects when any of several addresses is internal', async () => {
    await expect(
      resolveAndCheck('mixed.example', {
        resolver: staticResolver({ 'mixed.example': ['8.8.8.8', '10.0.0.1'] }),
      }),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it('maps DNS failures to a safe error', async () => {
    await expect(resolveAndCheck('missing.example', { resolver: staticResolver({}) })).rejects.toMatchObject({
      code: 'dns_failure',
    });
  });

  it('checks IP literals without DNS', async () => {
    await expect(resolveAndCheck('127.0.0.1')).rejects.toThrow(UnsafeUrlError);
    await expect(resolveAndCheck('[::1]')).rejects.toThrow(UnsafeUrlError);
    expect(await resolveAndCheck('8.8.8.8')).toEqual([{ address: '8.8.8.8', family: 4 }]);
  });
});

describe('safeFetch against a local test server', () => {
  type Handler = (req: IncomingMessage, res: ServerResponse) => void;
  let server: Server;
  let port: number;
  const routes = new Map<string, Handler>();
  const seen: { url: string; headers: IncomingMessage['headers'] }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ url: req.url ?? '', headers: req.headers });
      const h = routes.get((req.url ?? '').split('?')[0]!);
      if (h) h(req, res);
      else {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('nope');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;

    routes.set('/page', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><title>Job</title><body>Hello</body></html>');
    });
    routes.set('/secret', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('internal admin data');
    });
    routes.set('/to-loopback-literal', (_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/secret` });
      res.end();
    });
    routes.set('/to-localhost', (_req, res) => {
      res.writeHead(301, { location: `http://localhost:${port}/secret` });
      res.end();
    });
    routes.set('/to-metadata', (_req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/iam' });
      res.end();
    });
    routes.set('/to-internal-name', (_req, res) => {
      res.writeHead(307, { location: `http://internal.test:${port}/secret` });
      res.end();
    });
    routes.set('/to-file', (_req, res) => {
      res.writeHead(302, { location: 'file:///etc/passwd' });
      res.end();
    });
    routes.set('/hop1', (_req, res) => {
      res.writeHead(302, { location: '/hop2' });
      res.end();
    });
    routes.set('/hop2', (_req, res) => {
      res.writeHead(303, { location: `http://other.test:${port}/page` });
      res.end();
    });
    routes.set('/loop', (_req, res) => {
      res.writeHead(302, { location: '/loop' });
      res.end();
    });
    routes.set('/big', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(2 * 1024 * 1024) });
      res.end(Buffer.alloc(2 * 1024 * 1024, 97));
    });
    routes.set('/big-chunked', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      const chunk = Buffer.alloc(64 * 1024, 98);
      let sent = 0;
      const pump = () => {
        while (sent < 40 && res.write(chunk)) sent++;
        if (sent >= 40) res.end();
        else res.once('drain', pump);
      };
      res.on('error', () => {});
      pump();
    });
    routes.set('/binary', (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(Buffer.from([0, 1, 2]));
    });
    routes.set('/no-type', (_req, res) => {
      res.writeHead(200);
      res.end('x');
    });
    routes.set('/gzip', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' });
      res.end(gzipSync(Buffer.from('<p>compressed café</p>')));
    });
    routes.set('/gzip-bomb', (_req, res) => {
      const bomb = gzipSync(Buffer.alloc(8 * 1024 * 1024));
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-encoding': 'gzip',
        'content-length': bomb.length,
      });
      res.end(bomb);
    });
    routes.set('/weird-encoding', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'compress' });
      res.end('x');
    });
    routes.set('/hang', () => {
      /* never respond */
    });
  });

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
  });

  /** Test-only harness: map fake public names to the loopback server and permit ONLY those names. */
  const testOpts = (extra: Record<string, unknown> = {}) => {
    const calls: string[] = [];
    const resolver = async (host: string) => {
      calls.push(host);
      return staticResolver({
        'jobs.test': ['127.0.0.1'],
        'other.test': ['127.0.0.1'],
        'internal.test': ['10.0.0.5'],
      })(host);
    };
    return {
      calls,
      opts: {
        resolver,
        allowedPorts: [port],
        allowPrivateForTest: (_address: string, hostname: string) =>
          hostname === 'jobs.test' || hostname === 'other.test',
        accept: ['text/html', 'text/plain'],
        userAgent: 'ResumeStudioTest/1.0',
        ...extra,
      },
    };
  };

  it('production defaults block the loopback server outright', async () => {
    await expect(safeFetch(`http://127.0.0.1:${port}/page`, { allowedPorts: [port] })).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(safeFetch(`http://localhost:${port}/page`, { allowedPorts: [port] })).rejects.toThrow(
      UnsafeUrlError,
    );
  });

  it('fetches an allowed page and returns metadata', async () => {
    const { opts } = testOpts();
    const res = await safeFetch(`http://jobs.test:${port}/page`, opts);
    expect(res.status).toBe(200);
    expect(res.contentType).toBe('text/html');
    expect(res.text()).toContain('<title>Job</title>');
    expect(res.finalUrl).toBe(`http://jobs.test:${port}/page`);
    expect(res.redirects).toEqual([]);
    const last = seen.at(-1)!;
    expect(last.headers['user-agent']).toBe('ResumeStudioTest/1.0');
    expect(last.headers.host).toBe(`jobs.test:${port}`);
  });

  it.each([
    ['loopback literal', '/to-loopback-literal'],
    ['localhost name', '/to-localhost'],
    ['cloud metadata IP', '/to-metadata'],
    ['name resolving to private IP', '/to-internal-name'],
    ['non-http scheme', '/to-file'],
  ])('blocks redirect to %s without contacting it', async (_label, path) => {
    const before = seen.filter((s) => s.url === '/secret').length;
    const { opts } = testOpts();
    await expect(safeFetch(`http://jobs.test:${port}${path}`, opts)).rejects.toThrow(UnsafeUrlError);
    expect(seen.filter((s) => s.url === '/secret').length).toBe(before);
  });

  it('follows safe redirects, records hops and strips credentials on redirect', async () => {
    const { opts } = testOpts({ headers: { Authorization: 'Bearer abc', Cookie: 'sid=1', 'X-Trace': 't' } });
    const res = await safeFetch(`http://jobs.test:${port}/hop1`, opts);
    expect(res.status).toBe(200);
    expect(res.finalUrl).toBe(`http://other.test:${port}/page`);
    expect(res.redirects).toEqual([`http://jobs.test:${port}/hop2`, `http://other.test:${port}/page`]);
    const hop1 = seen.find((s) => s.url === '/hop1' && s.headers.authorization)!;
    expect(hop1.headers.authorization).toBe('Bearer abc');
    const final = seen.at(-1)!;
    expect(final.url).toBe('/page');
    expect(final.headers.authorization).toBeUndefined();
    expect(final.headers.cookie).toBeUndefined();
    expect(final.headers['x-trace']).toBe('t');
  });

  it('enforces the redirect limit', async () => {
    const { opts } = testOpts({ maxRedirects: 3 });
    await expect(safeFetch(`http://jobs.test:${port}/loop`, opts)).rejects.toMatchObject({
      code: 'too_many_redirects',
    });
  });

  it('enforces the size cap from content-length', async () => {
    const { opts } = testOpts({ maxBytes: 1024 * 1024 });
    await expect(safeFetch(`http://jobs.test:${port}/big`, opts)).rejects.toMatchObject({
      name: 'FetchLimitError',
      code: 'too_large',
    });
  });

  it('enforces the size cap while streaming without content-length', async () => {
    const { opts } = testOpts({ maxBytes: 1024 * 1024 });
    await expect(safeFetch(`http://jobs.test:${port}/big-chunked`, opts)).rejects.toMatchObject({
      code: 'too_large',
    });
  });

  it('rejects disallowed or missing content types', async () => {
    const { opts } = testOpts();
    await expect(safeFetch(`http://jobs.test:${port}/binary`, opts)).rejects.toThrow(FetchLimitError);
    await expect(safeFetch(`http://jobs.test:${port}/binary`, opts)).rejects.toMatchObject({
      code: 'content_type_not_allowed',
    });
    await expect(safeFetch(`http://jobs.test:${port}/no-type`, opts)).rejects.toMatchObject({
      code: 'content_type_not_allowed',
    });
  });

  it('times out slow servers', async () => {
    const { opts } = testOpts({ timeoutMs: 300 });
    const start = Date.now();
    await expect(safeFetch(`http://jobs.test:${port}/hang`, opts)).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('pins the connection to the validated address (resolves once per hop)', async () => {
    let n = 0;
    const rebinding = async (host: string): Promise<ResolvedAddress[]> => {
      n++;
      // First answer is the validated one; any later lookup would "rebind" to a blocked address.
      if (host === 'rebind.test') return [{ address: n === 1 ? '127.0.0.1' : '10.9.9.9', family: 4 }];
      throw new Error('ENOTFOUND');
    };
    const res = await safeFetch(`http://rebind.test:${port}/page`, {
      resolver: rebinding,
      allowedPorts: [port],
      allowPrivateForTest: (address: string) => address === '127.0.0.1',
      accept: ['text/html'],
    });
    expect(res.status).toBe(200);
    expect(n).toBe(1);
  });

  it('decodes compressed bodies and caps the decoded size (gzip bomb)', async () => {
    const { opts } = testOpts({ maxBytes: 1024 * 1024 });
    const res = await safeFetch(`http://jobs.test:${port}/gzip`, opts);
    expect(res.text()).toBe('<p>compressed café</p>');
    await expect(safeFetch(`http://jobs.test:${port}/gzip-bomb`, opts)).rejects.toMatchObject({
      code: 'too_large',
    });
    await expect(safeFetch(`http://jobs.test:${port}/weird-encoding`, opts)).rejects.toMatchObject({
      code: 'unsupported_encoding',
    });
  });

  it('honours an external abort signal', async () => {
    const { opts } = testOpts();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    await expect(
      safeFetch(`http://jobs.test:${port}/hang`, { ...opts, signal: ac.signal }),
    ).rejects.toMatchObject({
      code: 'aborted',
    });
  });

  it('refuses the test hook when NODE_ENV=production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { opts } = testOpts();
      await expect(safeFetch(`http://jobs.test:${port}/page`, opts)).rejects.toThrow(/production/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('returns non-2xx statuses to the caller', async () => {
    const { opts } = testOpts();
    const res = await safeFetch(`http://jobs.test:${port}/missing`, opts);
    expect(res.status).toBe(404);
  });
});

describe('local provider allowlist', () => {
  const allow = '127.0.0.1:11434,localhost:11434,[::1]:11434,ollama:11434';

  it('parses host:port allowlists', () => {
    expect(parseHostPortAllowlist(allow)).toEqual([
      { host: '127.0.0.1', port: 11434 },
      { host: 'localhost', port: 11434 },
      { host: '::1', port: 11434 },
      { host: 'ollama', port: 11434 },
    ]);
    expect(parseHostPortAllowlist('')).toEqual([]);
    expect(parseHostPortAllowlist(undefined)).toEqual([]);
    expect(parseHostPortAllowlist('nohost, :80, host:99999, host:abc')).toEqual([]);
  });

  it.each([
    ['http://localhost:11434/api/generate', true],
    ['http://127.0.0.1:11434', true],
    ['http://[::1]:11434/', true],
    ['http://ollama:11434/v1', true],
    ['HTTP://LOCALHOST:11434/', true],
    ['http://localhost:11435/', false],
    ['http://localhost/', false],
    ['http://169.254.169.254:11434/', false],
    ['http://user:pw@localhost:11434/', false],
    ['file:///localhost:11434', false],
    ['ftp://localhost:11434/', false],
    ['not a url', false],
  ])('%s -> %s', (url, expected) => {
    expect(isAllowedLocalProviderEndpoint(url, allow)).toBe(expected);
  });

  it('denies everything when the allowlist is empty', () => {
    expect(isAllowedLocalProviderEndpoint('http://localhost:11434/', '')).toBe(false);
    expect(isAllowedLocalProviderEndpoint('http://localhost:11434/', [])).toBe(false);
  });
});

describe('isLocalNetworkAddress', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.20', '::1', 'fd12:3456::1', '::ffff:127.0.0.1'])(
    'accepts %s',
    (a) => expect(isLocalNetworkAddress(a)).toBe(true),
  );
  it.each([
    '8.8.8.8',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '2606:4700::1',
    'fe80::1',
    'localhost',
    '',
    '10.0.0.1%eth0',
  ])('rejects %s', (a) => expect(isLocalNetworkAddress(a)).toBe(false));
});
