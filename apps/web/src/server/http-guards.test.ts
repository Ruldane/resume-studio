import { DomainError } from '@resume-studio/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { clientKey, PATH_LIMITS, policyFor, readBodyCapped, readFormCapped } from './http-guards';

function chunked(total: number, chunk = 1024): Request {
  // A stream without Content-Length (as with Transfer-Encoding: chunked).
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) return controller.close();
      const n = Math.min(chunk, total - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n));
    },
  });
  return new Request('http://localhost/api/v1/x', {
    method: 'POST',
    body,
    duplex: 'half',
  } as RequestInit);
}

describe('capped body reading', () => {
  it('rejects a chunked body that exceeds the cap without a Content-Length header', async () => {
    const req = chunked(50_000);
    expect(req.headers.get('content-length')).toBeNull();
    const err = await readBodyCapped(req, 10_000).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('payload_too_large');
  });

  it('rejects early when Content-Length already exceeds the cap', async () => {
    const req = new Request('http://localhost/x', {
      method: 'POST',
      body: new Uint8Array(100),
      headers: { 'content-length': '5000000' },
    });
    await expect(readBodyCapped(req, 1000)).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('returns the exact bytes for a body within the cap and parses multipart forms', async () => {
    const fd = new FormData();
    fd.set('title', 'Résumé');
    fd.set('file', new File([new Uint8Array([1, 2, 3])], 'a.txt'));
    const req = new Request('http://localhost/x', { method: 'POST', body: fd });
    const form = await readFormCapped(req, 10_000);
    expect(form.get('title')).toBe('Résumé');
    expect((form.get('file') as File).size).toBe(3);
  });

  it('refuses an oversized multipart upload', async () => {
    const fd = new FormData();
    fd.set('file', new File([new Uint8Array(200_000)], 'big.pdf'));
    const req = new Request('http://localhost/x', { method: 'POST', body: fd });
    await expect(readFormCapped(req, 50_000)).rejects.toMatchObject({ code: 'payload_too_large' });
  });
});

describe('rate-limit policy table', () => {
  it.each([
    ['POST', '/api/v1/auth/login', 'auth'],
    ['POST', '/api/v1/auth/demo', 'auth'],
    ['POST', '/api/v1/auth/register', 'auth'],
    ['POST', '/api/v1/auth/password', 'auth'],
    ['POST', '/api/v1/candidates/abc/sources', 'upload'],
    ['POST', '/api/v1/design/reconstruct', 'upload'],
    ['POST', '/api/v1/jobs', 'outbound_fetch'],
    ['POST', '/api/v1/providers/abc/test', 'integration_test'],
    ['POST', '/api/v1/mcp/connections/abc/call', 'integration_test'],
    ['POST', '/api/v1/candidates/abc/tremplin/test', 'integration_test'],
    ['POST', '/api/v1/candidates/abc/tremplin/sync', 'outbound_fetch'],
    ['POST', '/api/v1/applications/abc/tremplin/plan-gap', 'outbound_fetch'],
    ['POST', '/api/v1/runs', 'model_work'],
    ['POST', '/api/v1/applications/abc/letter', 'model_work'],
    ['POST', '/api/v1/skills/generate', 'model_work'],
    ['POST', '/api/v1/spoken-interviews/abc/audio', 'transcription'],
    ['POST', '/api/v1/spoken-interviews/abc/audio/def/retry', 'transcription'],
    ['POST', '/api/v1/spoken-interviews/abc/extract', 'model_work'],
  ] as const)('%s %s -> %s', (method, path, policy) => {
    expect(policyFor(method, path)).toBe(policy);
  });

  it('does not limit reads or unrelated writes', () => {
    expect(policyFor('GET', '/api/v1/runs')).toBeUndefined();
    expect(policyFor('GET', '/api/v1/jobs')).toBeUndefined();
    expect(policyFor('POST', '/api/v1/candidates')).toBeUndefined();
    expect(policyFor('POST', '/api/v1/spoken-interviews/abc/transcript')).toBeUndefined();
    expect(PATH_LIMITS.every((l) => l.method === 'POST')).toBe(true);
  });
});

describe('client key', () => {
  const prev = process.env.TRUST_PROXY;
  afterEach(() => {
    if (prev === undefined) Reflect.deleteProperty(process.env, 'TRUST_PROXY');
    else process.env.TRUST_PROXY = prev;
  });

  it('ignores X-Forwarded-For unless a trusted proxy is configured', () => {
    const req = new Request('http://localhost/x', {
      headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
    });
    Reflect.deleteProperty(process.env, 'TRUST_PROXY');
    expect(clientKey(req)).toBe('ip:direct');
    process.env.TRUST_PROXY = 'true';
    expect(clientKey(req)).toBe('ip:203.0.113.9');
  });
});
