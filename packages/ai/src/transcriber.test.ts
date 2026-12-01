/** Transcriber adapter: endpoint normalisation, local-only policy, response mapping. No network, no real audio. */
import { describe, expect, it } from 'vitest';
import {
  assertLocalTranscriberHost,
  createFakeTranscriber,
  createHttpTranscriber,
  createNoneTranscriber,
  createTranscriberFromEnv,
  parseTranscriptionResponse,
  TranscriberError,
  transcriptionEndpoint,
} from './transcriber';

const audio = { bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/webm', filename: 'a.webm' };

async function kind(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(TranscriberError);
  return (e as TranscriberError).kind;
}

describe('transcriptionEndpoint', () => {
  it.each([
    ['http://127.0.0.1:8000', 'http://127.0.0.1:8000/v1/audio/transcriptions'],
    ['http://127.0.0.1:8000/', 'http://127.0.0.1:8000/v1/audio/transcriptions'],
    ['http://127.0.0.1:8000/v1', 'http://127.0.0.1:8000/v1/audio/transcriptions'],
    ['http://127.0.0.1:8000/v1/audio/transcriptions', 'http://127.0.0.1:8000/v1/audio/transcriptions'],
    ['http://127.0.0.1:8000/x?token=1#h', 'http://127.0.0.1:8000/x/v1/audio/transcriptions'],
  ])('%s', (input, out) => expect(transcriptionEndpoint(input).href).toBe(out));

  it('rejects other schemes, credentials and garbage', () => {
    expect(() => transcriptionEndpoint('ftp://127.0.0.1')).toThrow(TranscriberError);
    expect(() => transcriptionEndpoint('http://u:p@127.0.0.1')).toThrow(TranscriberError);
    expect(() => transcriptionEndpoint('nonsense')).toThrow(TranscriberError);
  });
});

describe('local-only host policy', () => {
  const resolver = (map: Record<string, string[]>) => async (h: string) => {
    const list = map[h];
    if (!list) throw new Error('ENOTFOUND');
    return list.map((address) => ({ address }));
  };

  it('accepts loopback, private literals and localhost', async () => {
    for (const u of [
      'http://127.0.0.1:9000/',
      'http://[::1]:9000/',
      'http://192.168.1.5/',
      'http://10.0.0.2:8000/',
      'http://localhost:9000/',
    ])
      await expect(assertLocalTranscriberHost(new URL(u))).resolves.toBeUndefined();
  });

  it('refuses public and metadata addresses unless remote is allowed', async () => {
    for (const u of ['http://8.8.8.8/', 'http://169.254.169.254/', 'http://[2606:4700::1]/'])
      expect(await kind(assertLocalTranscriberHost(new URL(u)))).toBe('unsafe_endpoint');
    await expect(assertLocalTranscriberHost(new URL('http://8.8.8.8/'), { allowRemote: true })).resolves.toBe(
      undefined,
    );
  });

  it('resolves names and requires every address to be local (compose service names pass)', async () => {
    const r = resolver({
      transcriber: ['172.18.0.4'],
      mixed: ['172.18.0.4', '8.8.8.8'],
      rebind: ['93.184.216.34'],
    });
    await expect(
      assertLocalTranscriberHost(new URL('http://transcriber:8000/'), { resolver: r }),
    ).resolves.toBe(undefined);
    expect(await kind(assertLocalTranscriberHost(new URL('http://mixed/'), { resolver: r }))).toBe(
      'unsafe_endpoint',
    );
    expect(await kind(assertLocalTranscriberHost(new URL('http://rebind/'), { resolver: r }))).toBe(
      'unsafe_endpoint',
    );
    expect(await kind(assertLocalTranscriberHost(new URL('http://nowhere/'), { resolver: r }))).toBe(
      'unavailable',
    );
  });
});

describe('response mapping', () => {
  it('maps verbose_json seconds to milliseconds and drops empty segments', () => {
    const r = parseTranscriptionResponse({
      text: ' Hello there. Second line. ',
      segments: [
        { start: 0, end: 1.5, text: ' Hello there. ' },
        { start: 1.5, end: 1.6, text: '   ' },
        { start: 1.6, end: 3.2504, text: 'Second line.' },
      ],
    });
    expect(r.segments).toEqual([
      { startMs: 0, endMs: 1500, text: 'Hello there.' },
      { startMs: 1600, endMs: 3250, text: 'Second line.' },
    ]);
    expect(r.text).toBe('Hello there. Second line.');
  });

  it('wraps a text-only response in one segment', () => {
    expect(parseTranscriptionResponse({ text: 'Only text', duration: 4 }).segments).toEqual([
      { startMs: 0, endMs: 4000, text: 'Only text' },
    ]);
  });

  it('never lets an end time precede its start', () => {
    const r = parseTranscriptionResponse({ segments: [{ start: 5, end: 2, text: 'x' }] });
    expect(r.segments[0]).toEqual({ startMs: 5000, endMs: 5000, text: 'x' });
  });

  it('rejects non-objects', () => {
    expect(() => parseTranscriptionResponse('nope')).toThrow(TranscriberError);
  });
});

describe('http transcriber', () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('posts multipart to the endpoint with the model and language, and parses the result', async () => {
    let seen: { url: string; form: FormData; init: RequestInit } | null = null;
    const t = createHttpTranscriber({
      url: 'http://127.0.0.1:8000',
      model: 'local-whisper',
      fetch: (async (url: URL, init: RequestInit) => {
        seen = { url: String(url), form: init.body as FormData, init };
        return json({ text: 'Bonjour', segments: [{ start: 0, end: 1, text: 'Bonjour' }] });
      }) as unknown as typeof fetch,
    });
    const out = await t.transcribe(audio, { language: 'fr' });
    expect(out.segments).toEqual([{ startMs: 0, endMs: 1000, text: 'Bonjour' }]);
    expect(seen!.url).toBe('http://127.0.0.1:8000/v1/audio/transcriptions');
    expect(seen!.form.get('model')).toBe('local-whisper');
    expect(seen!.form.get('language')).toBe('fr');
    expect(seen!.form.get('response_format')).toBe('verbose_json');
    expect(seen!.form.get('file')).toBeInstanceOf(Blob);
    expect(seen!.init.redirect).toBe('manual');
    expect(JSON.stringify(seen!.init.headers ?? {})).not.toMatch(/authorization|cookie/i);
    expect(t.info()).toMatchObject({
      kind: 'http',
      local: true,
      host: '127.0.0.1:8000',
      model: 'local-whisper',
    });
  });

  it('refuses a public host before any request is made', async () => {
    let called = false;
    const t = createHttpTranscriber({
      url: 'http://8.8.8.8:8000',
      fetch: (async () => {
        called = true;
        return json({});
      }) as unknown as typeof fetch,
    });
    expect(await kind(t.transcribe(audio, { language: 'en' }))).toBe('unsafe_endpoint');
    expect(called).toBe(false);
    expect(t.info().local).toBe(false);
  });

  it('refuses redirects, maps errors without echoing bodies, and handles unreachable servers', async () => {
    const make = (f: () => Promise<Response>) =>
      createHttpTranscriber({ url: 'http://127.0.0.1:8000', fetch: f as unknown as typeof fetch });
    expect(
      await kind(
        make(
          async () => new Response('', { status: 302, headers: { location: 'http://evil.test' } }),
        ).transcribe(audio, { language: 'en' }),
      ),
    ).toBe('unsafe_endpoint');
    const failing = make(async () => new Response('SECRET TRANSCRIPT TEXT', { status: 500 }));
    const err = await failing.transcribe(audio, { language: 'en' }).catch((e: unknown) => e);
    expect((err as TranscriberError).kind).toBe('failed');
    expect((err as TranscriberError).message).not.toContain('SECRET');
    expect(
      await kind(
        make(async () => {
          throw new TypeError('fetch failed http://127.0.0.1:8000');
        }).transcribe(audio, { language: 'en' }),
      ),
    ).toBe('unavailable');
    expect(await kind(make(async () => new Response('not json')).transcribe(audio, { language: 'en' }))).toBe(
      'bad_response',
    );
  });

  it('caps the response size', async () => {
    const t = createHttpTranscriber({
      url: 'http://127.0.0.1:8000',
      maxResponseBytes: 50,
      fetch: (async () => new Response('x'.repeat(500))) as unknown as typeof fetch,
    });
    expect(await kind(t.transcribe(audio, { language: 'en' }))).toBe('bad_response');
  });

  it('aborts when the caller cancels', async () => {
    const ctl = new AbortController();
    const t = createHttpTranscriber({
      url: 'http://127.0.0.1:8000',
      fetch: ((_u: URL, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
        })) as unknown as typeof fetch,
    });
    const p = t.transcribe(audio, { language: 'en', signal: ctl.signal });
    ctl.abort();
    expect(await kind(p)).toBe('aborted');
  });
});

describe('createTranscriberFromEnv', () => {
  it('is none without TRANSCRIBER_URL and refuses to transcribe', async () => {
    const t = createTranscriberFromEnv({});
    expect(t.info()).toMatchObject({ kind: 'none', available: false });
    expect(await kind(t.transcribe(audio, { language: 'en' }))).toBe('unavailable');
    expect(await kind(createNoneTranscriber().transcribe(audio, { language: 'en' }))).toBe('unavailable');
  });

  it('builds an http transcriber from env, and survives an invalid URL', async () => {
    const ok = createTranscriberFromEnv({ TRANSCRIBER_URL: 'http://127.0.0.1:9000', TRANSCRIBER_MODEL: 'm' });
    expect(ok.info()).toMatchObject({ kind: 'http', available: true, model: 'm' });
    const bad = createTranscriberFromEnv({ TRANSCRIBER_URL: 'ftp://nope' });
    expect(bad.info().available).toBe(false);
    expect(await kind(bad.transcribe(audio, { language: 'en' }))).toBe('unavailable');
  });
});

describe('fake transcriber', () => {
  it('records calls and returns the script', async () => {
    const f = createFakeTranscriber({ text: 'hi', segments: [{ startMs: 0, endMs: 10, text: 'hi' }] });
    expect((await f.transcribe(audio, { language: 'fr' })).text).toBe('hi');
    expect(f.calls).toEqual([{ bytes: 3, mimeType: 'audio/webm', language: 'fr' }]);
  });
});
