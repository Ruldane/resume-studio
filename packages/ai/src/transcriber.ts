/**
 * Speech-to-text adapter for the spoken career interview. Independent from the language-model providers: a
 * deployment can have a local transcriber and no model, a model and no transcriber, or neither (manual transcript).
 *
 *  - `none`: nothing configured. `transcribe` always throws `unavailable`; the app falls back to typed/pasted text.
 *  - `http`: an OpenAI-compatible `POST …/v1/audio/transcriptions` endpoint (faster-whisper-server, whisper.cpp
 *    server, LocalAI, …) set with TRANSCRIBER_URL. It is intended for a LOCAL open-source Whisper server, so the host
 *    must resolve only to loopback or private-network addresses unless the administrator sets
 *    TRANSCRIBER_ALLOW_REMOTE=true. Redirects are never followed and no credentials are ever sent.
 *
 * Audio and transcripts are candidate data: error messages never echo response bodies or the full URL.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isLocalNetworkAddress } from '@resume-studio/security';

export type TranscriptionLanguage = 'en' | 'fr';

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranscriptionResult {
  text: string;
  segments: TranscriptSegment[];
}

export interface AudioInput {
  bytes: Uint8Array;
  mimeType: string;
  filename?: string;
}

export interface TranscribeOptions {
  language: TranscriptionLanguage;
  signal?: AbortSignal;
}

export type TranscriberErrorKind =
  | 'unavailable'
  | 'unsafe_endpoint'
  | 'timeout'
  | 'aborted'
  | 'bad_response'
  | 'failed';

export class TranscriberError extends Error {
  override readonly name = 'TranscriberError';
  constructor(
    readonly kind: TranscriberErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface TranscriberInfo {
  kind: 'none' | 'http' | 'fake';
  available: boolean;
  /** True when audio never leaves the machine / local network. */
  local: boolean;
  /** Host (and port) only; never a path or credentials. */
  host: string | null;
  model: string | null;
}

export interface Transcriber {
  info(): TranscriberInfo;
  transcribe(audio: AudioInput, options: TranscribeOptions): Promise<TranscriptionResult>;
}

// ───────────────────────────── none ─────────────────────────────

export function createNoneTranscriber(): Transcriber {
  return {
    info: () => ({ kind: 'none', available: false, local: true, host: null, model: null }),
    async transcribe() {
      throw new TranscriberError(
        'unavailable',
        'No transcriber is configured. Paste or type the transcript instead.',
      );
    },
  };
}

// ───────────────────────────── http (OpenAI-compatible) ─────────────────────────────

export type HostResolver = (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;

const defaultResolver: HostResolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

const stripBrackets = (h: string) => (h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h);

export interface HttpTranscriberOptions {
  url: string;
  model?: string;
  allowRemote?: boolean;
  /** Overall request timeout. Whisper on CPU can take a while for a long chunk. */
  timeoutMs?: number;
  /** Largest response body read (a verbose JSON transcript is small). */
  maxResponseBytes?: number;
  fetch?: typeof fetch;
  resolver?: HostResolver;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_RESPONSE = 4 * 1024 * 1024;

/** Normalises TRANSCRIBER_URL into the full `/audio/transcriptions` endpoint. */
export function transcriptionEndpoint(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new TranscriberError('unsafe_endpoint', 'TRANSCRIBER_URL is not a valid URL.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new TranscriberError('unsafe_endpoint', 'TRANSCRIBER_URL must use http or https.');
  if (u.username || u.password)
    throw new TranscriberError('unsafe_endpoint', 'TRANSCRIBER_URL must not contain credentials.');
  u.search = '';
  u.hash = '';
  const path = u.pathname.replace(/\/+$/, '');
  if (path.endsWith('/audio/transcriptions')) u.pathname = path;
  else if (path.endsWith('/v1')) u.pathname = `${path}/audio/transcriptions`;
  else u.pathname = `${path}/v1/audio/transcriptions`;
  return u;
}

/**
 * Throws unless every address the host resolves to is loopback or private-network (or `allowRemote`). Checked on every
 * call, so a hostname that later starts pointing at a public address is refused.
 */
export async function assertLocalTranscriberHost(
  url: URL,
  opts: { allowRemote?: boolean; resolver?: HostResolver } = {},
): Promise<void> {
  if (opts.allowRemote) return;
  const host = stripBrackets(url.hostname).toLowerCase().replace(/\.+$/, '');
  const refuse = () =>
    new TranscriberError(
      'unsafe_endpoint',
      'The transcriber must run on this machine or your local network. Set TRANSCRIBER_ALLOW_REMOTE=true only if you accept sending audio to a remote server.',
    );
  if (isIP(host) !== 0) {
    if (!isLocalNetworkAddress(host)) throw refuse();
    return;
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return;
  let addresses: ReadonlyArray<{ address: string }>;
  try {
    addresses = await (opts.resolver ?? defaultResolver)(host);
  } catch {
    throw new TranscriberError('unavailable', 'The transcriber host could not be resolved.');
  }
  if (addresses.length === 0 || !addresses.every((a) => isLocalNetworkAddress(a.address))) throw refuse();
}

const toMs = (seconds: unknown) =>
  typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;

/** Maps an OpenAI `verbose_json` (or plain `{ text }`) response into the adapter contract. */
export function parseTranscriptionResponse(json: unknown): TranscriptionResult {
  if (!json || typeof json !== 'object')
    throw new TranscriberError('bad_response', 'The transcriber returned an unexpected response.');
  const body = json as { text?: unknown; segments?: unknown; duration?: unknown };
  const segments: TranscriptSegment[] = [];
  if (Array.isArray(body.segments)) {
    let cursor = 0;
    for (const raw of body.segments) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as { start?: unknown; end?: unknown; text?: unknown };
      const text = typeof s.text === 'string' ? s.text.replace(/\s+/g, ' ').trim() : '';
      if (!text) continue;
      const startMs = toMs(s.start) ?? cursor;
      const endMs = Math.max(startMs, toMs(s.end) ?? startMs);
      segments.push({ startMs, endMs, text });
      cursor = endMs;
    }
  }
  const text =
    typeof body.text === 'string' && body.text.trim()
      ? body.text.trim()
      : segments.map((s) => s.text).join(' ');
  if (segments.length === 0 && text) {
    // A server that only returns `text`: one segment spanning the reported duration (or zero when unknown).
    const end = toMs(body.duration) ?? 0;
    segments.push({ startMs: 0, endMs: end, text: text.replace(/\s+/g, ' ') });
  }
  return { text, segments };
}

export function createHttpTranscriber(options: HttpTranscriberOptions): Transcriber {
  const endpoint = transcriptionEndpoint(options.url);
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE;
  const model = options.model?.trim() || null;
  const hostLabel = endpoint.host;
  // Literal hosts are judged now; DNS names are verified on every call, so without ALLOW_REMOTE they are local.
  const literal = stripBrackets(endpoint.hostname).toLowerCase();
  const isLiteralLocal =
    isIP(literal) !== 0
      ? isLocalNetworkAddress(literal)
      : literal === 'localhost' || literal.endsWith('.localhost');
  const local = isLiteralLocal || (isIP(literal) === 0 && !options.allowRemote);

  return {
    info: () => ({ kind: 'http', available: true, local, host: hostLabel, model }),
    async transcribe(audio, opts) {
      await assertLocalTranscriberHost(endpoint, {
        allowRemote: options.allowRemote,
        resolver: options.resolver,
      });
      const form = new FormData();
      const filename = audio.filename?.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'audio.webm';
      form.set('file', new Blob([audio.bytes as BlobPart], { type: audio.mimeType }), filename);
      if (model) form.set('model', model);
      form.set('language', opts.language);
      form.set('response_format', 'verbose_json');
      form.set('temperature', '0');

      const ctl = new AbortController();
      const timer = setTimeout(
        () => ctl.abort(new TranscriberError('timeout', 'Transcription timed out.')),
        timeoutMs,
      );
      const onAbort = () => ctl.abort(new TranscriberError('aborted', 'Transcription was cancelled.'));
      if (opts.signal?.aborted) onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        if (ctl.signal.aborted && ctl.signal.reason instanceof TranscriberError) throw ctl.signal.reason;
        let res: Response;
        try {
          res = await fetchImpl(endpoint, {
            method: 'POST',
            body: form,
            redirect: 'manual',
            signal: ctl.signal,
            headers: { accept: 'application/json' },
          });
        } catch (e) {
          if (ctl.signal.aborted && ctl.signal.reason instanceof TranscriberError) throw ctl.signal.reason;
          if (e instanceof TranscriberError) throw e;
          throw new TranscriberError('unavailable', 'The transcriber could not be reached.');
        }
        if (res.status >= 300 && res.status < 400)
          throw new TranscriberError(
            'unsafe_endpoint',
            'The transcriber tried to redirect; this is refused.',
          );
        if (!res.ok)
          throw new TranscriberError(
            res.status === 404 || res.status === 503 ? 'unavailable' : 'failed',
            `The transcriber answered with status ${res.status}.`,
          );
        const text = await readCapped(res, maxBytes, ctl.signal);
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          throw new TranscriberError('bad_response', 'The transcriber returned an unexpected response.');
        }
        return parseTranscriptionResponse(json);
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted && signal.reason instanceof TranscriberError) throw signal.reason;
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        throw new TranscriberError('bad_response', 'The transcriber response is too large.');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof TranscriberError) throw e;
    if (signal.aborted && signal.reason instanceof TranscriberError) throw signal.reason;
    throw new TranscriberError('failed', 'The transcriber response could not be read.');
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

// ───────────────────────────── env ─────────────────────────────

export interface TranscriberEnv {
  TRANSCRIBER_URL?: string;
  TRANSCRIBER_MODEL?: string;
  TRANSCRIBER_ALLOW_REMOTE?: string;
  TRANSCRIBER_TIMEOUT_MS?: string;
}

/**
 * `none` unless TRANSCRIBER_URL is set. An invalid URL never crashes the app: it yields a transcriber that reports
 * the configuration problem when used, so the manual transcript path keeps working.
 */
export function createTranscriberFromEnv(env: TranscriberEnv = process.env as TranscriberEnv): Transcriber {
  const url = env.TRANSCRIBER_URL?.trim();
  if (!url) return createNoneTranscriber();
  const timeout = Number.parseInt(env.TRANSCRIBER_TIMEOUT_MS ?? '', 10);
  try {
    return createHttpTranscriber({
      url,
      model: env.TRANSCRIBER_MODEL,
      allowRemote: env.TRANSCRIBER_ALLOW_REMOTE === 'true',
      timeoutMs: Number.isFinite(timeout) && timeout >= 5_000 ? timeout : undefined,
    });
  } catch (err) {
    const message = err instanceof TranscriberError ? err.message : 'TRANSCRIBER_URL is not valid.';
    return {
      info: () => ({ kind: 'http', available: false, local: true, host: null, model: null }),
      async transcribe() {
        throw new TranscriberError('unavailable', message);
      },
    };
  }
}

// ───────────────────────────── test double ─────────────────────────────

/** Deterministic transcriber for tests and demos: returns the scripted result (or throws the scripted error). */
export function createFakeTranscriber(
  script: TranscriptionResult | Error | ((audio: AudioInput, o: TranscribeOptions) => TranscriptionResult),
): Transcriber & { calls: Array<{ bytes: number; mimeType: string; language: TranscriptionLanguage }> } {
  const calls: Array<{ bytes: number; mimeType: string; language: TranscriptionLanguage }> = [];
  return {
    calls,
    info: () => ({ kind: 'fake', available: true, local: true, host: 'fake.invalid', model: 'fake' }),
    async transcribe(audio, o) {
      calls.push({ bytes: audio.bytes.byteLength, mimeType: audio.mimeType, language: o.language });
      if (script instanceof Error) throw script;
      return typeof script === 'function' ? script(audio, o) : script;
    },
  };
}
