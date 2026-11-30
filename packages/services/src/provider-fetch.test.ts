import { ProviderError } from '@resume-studio/ai';
import { describe, expect, it } from 'vitest';
import { createGuardedProviderFetch } from './provider-fetch';

const answers = (addr: string) => async () => [{ address: addr, family: addr.includes(':') ? 6 : 4 }];

function setup(opts: { resolveTo?: string; allow?: string } = {}) {
  const calls: Array<{ url: string; redirect?: string }> = [];
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), redirect: init?.redirect });
    return new Response('{}');
  }) as typeof fetch;
  const f = createGuardedProviderFetch({
    allowLocalHosts: () => opts.allow,
    resolver: answers(opts.resolveTo ?? '93.184.216.34'),
    fetch: base,
  });
  return { f, calls };
}

describe('guarded provider fetch', () => {
  it('lets a public https host through and forbids redirects', async () => {
    const { f, calls } = setup();
    await f('https://api.provider.example/v1/chat', { method: 'POST' });
    expect(calls).toEqual([{ url: 'https://api.provider.example/v1/chat', redirect: 'error' }]);
  });

  it.each([['10.1.2.3'], ['127.0.0.1'], ['169.254.169.254'], ['192.168.0.10'], ['::1']])(
    'refuses a name that resolves to %s before any request is sent',
    async (addr) => {
      const { f, calls } = setup({ resolveTo: addr });
      const err = await f('https://rebind.example/v1/x').then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe('unsafe_endpoint');
      expect(calls).toHaveLength(0);
    },
  );

  it('refuses plain http to a remote host', async () => {
    const { f, calls } = setup();
    await expect(f('http://api.provider.example/v1')).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(0);
  });

  it('allows an administrator-allow-listed local endpoint without an address check, but only that host:port', async () => {
    const { f, calls } = setup({ resolveTo: '127.0.0.1', allow: 'localhost:11434' });
    await f('http://localhost:11434/v1/chat/completions');
    expect(calls).toHaveLength(1);
    await expect(f('http://localhost:9999/v1')).rejects.toBeInstanceOf(ProviderError);
    await expect(f('http://127.0.0.1:11434/v1')).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(1);
  });
});
