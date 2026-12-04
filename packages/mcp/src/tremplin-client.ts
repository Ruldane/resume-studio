/**
 * Client for the candidate's own Tremplin MCP server: stateless Streamable HTTP, JSON-RPC over POST, plain JSON
 * answers. It uses node:http(s) instead of fetch because Tremplin only answers local Host headers and Node's fetch
 * silently drops a custom Host header; from a container the request goes to `host.docker.internal` with
 * `Host: 127.0.0.1:8000`.
 *
 * Safety: the endpoint is checked before every call (public HTTPS, or an exact allow-listed host:port), public hosts
 * are DNS-checked and the socket is pinned to the checked addresses, redirects are never followed, the Host override is
 * limited to loopback names, time and response size are capped, and the bearer token is never logged or put in an
 * error message. Text from Tremplin is untrusted data: `<donnee_non_fiable>` wrappers are stripped, control characters
 * removed and lengths capped.
 */
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { DomainError } from '@resume-studio/domain';
import {
  isAllowedLocalProviderEndpoint,
  type Resolver,
  resolveAndCheck,
  UnsafeUrlError,
} from '@resume-studio/security';
import {
  assertTremplinEndpoint,
  TREMPLIN_HOST_HEADER_RE,
  type TremplinClientPort,
  type TremplinTarget,
  TremplinToolError,
  tremplinAllowedHosts,
} from '@resume-studio/services';

export interface TremplinClientOptions {
  /** `host:port` allowlist (defaults to ALLOW_LOCAL_PROVIDER_HOSTS plus TREMPLIN_ALLOWED_HOSTS). */
  allowedHosts?: () => string | undefined;
  /** Per HTTP attempt. */
  timeoutMs?: number;
  /** Largest accepted response body. */
  maxBytes?: number;
  /** Longest total time spent waiting on 429 Retry-After across one call. */
  maxTotalWaitMs?: number;
  maxRetries?: number;
  /** Test seams. */
  sleep?: (ms: number) => Promise<void>;
  resolver?: Resolver;
}

const MAX_STRING = 20_000;
const DEFAULT_RETRY_AFTER_MS = 5_000;
const CLIENT_INFO = { name: 'resume-studio', version: '0.1.0' };

/** Removes the untrusted-data wrapper Tremplin puts around web text, and control characters. */
export function stripUntrustedTags(s: string): string {
  let out = '';
  for (const ch of s.replace(/<\/?donnee_non_fiable\s*>/gi, '')) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || c === 0x09 || (c >= 0x20 && c !== 0x7f)) out += ch;
  }
  return out;
}

/** Recursively strips and caps every string of a decoded Tremplin value (depth and size bounded). */
export function sanitizeTremplinValue(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') {
    const t = stripUntrustedTags(v);
    return t.length > MAX_STRING ? t.slice(0, MAX_STRING) : t;
  }
  if (depth > 12 || v === null || typeof v !== 'object') return typeof v === 'object' ? null : v;
  if (Array.isArray(v)) return v.slice(0, 2_000).map((x) => sanitizeTremplinValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v).slice(0, 200)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k.slice(0, 100)] = sanitizeTremplinValue(x, depth + 1);
  }
  return out;
}

interface HttpResult {
  status: number;
  retryAfter: string | undefined;
  contentType: string;
  body: string;
}

export function createTremplinClient(opts: TremplinClientOptions = {}): TremplinClientPort {
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxTotalWaitMs = opts.maxTotalWaitMs ?? 120_000;
  const maxRetries = opts.maxRetries ?? 3;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const allow = () => opts.allowedHosts?.() ?? tremplinAllowedHosts();
  let rpcId = 0;

  /** Same checks before every request; returns the validated URL and, for public hosts, the pinned addresses. */
  async function guard(target: TremplinTarget) {
    const url = assertTremplinEndpoint(target.url, allow());
    if (target.hostHeader !== undefined && !TREMPLIN_HOST_HEADER_RE.test(target.hostHeader)) {
      throw new DomainError('validation_failed', 'The Host override must be a loopback name.');
    }
    const allowList = allow();
    // An exact administrator-allowlisted host:port is trusted as configured; anything else must be public.
    const trusted = isAllowedLocalProviderEndpoint(url, allowList);
    let pinned: Array<{ address: string; family: 4 | 6 }> | undefined;
    if (!trusted) {
      try {
        pinned = await resolveAndCheck(url.hostname, { resolver: opts.resolver });
      } catch (e) {
        if (e instanceof UnsafeUrlError) {
          throw new DomainError('policy_blocked', `Connection refused by network policy: ${e.message}`);
        }
        throw e;
      }
    }
    return { url, pinned, hostHeader: trusted ? target.hostHeader : undefined };
  }

  function post(
    url: URL,
    target: TremplinTarget,
    body: string,
    pinned: Array<{ address: string; family: 4 | 6 }> | undefined,
    signal: AbortSignal | undefined,
  ): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
      const secure = url.protocol === 'https:';
      const lookup: LookupFunction | undefined = pinned
        ? (_host, options, cb) => {
            const first = pinned[0]!;
            if ((options as { all?: boolean }).all) {
              (cb as unknown as (e: null, a: unknown) => void)(
                null,
                pinned.map((p) => ({ address: p.address, family: p.family })),
              );
            } else cb(null, first.address, first.family);
          }
        : undefined;
      const req = (secure ? https : http).request(
        {
          protocol: url.protocol,
          hostname: url.hostname.replace(/^\[|\]$/g, ''),
          port: url.port || (secure ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          agent: false,
          timeout: timeoutMs,
          lookup,
          headers: {
            // An explicit Host is honoured by node:http (fetch would drop it).
            ...(target.hostHeader && { Host: target.hostHeader }),
            Authorization: `Bearer ${target.token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) {
              reject(new DomainError('provider_error', 'Tremplin answered with too much data.'));
              req.destroy();
              return;
            }
            chunks.push(c);
          });
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              retryAfter: Array.isArray(res.headers['retry-after'])
                ? res.headers['retry-after'][0]
                : res.headers['retry-after'],
              contentType: String(res.headers['content-type'] ?? ''),
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
          res.on('error', reject);
        },
      );
      req.on('timeout', () =>
        req.destroy(new DomainError('unavailable', 'Tremplin did not answer in time.', undefined, true)),
      );
      req.on('error', (err) => {
        if (err instanceof DomainError) return reject(err);
        // Never echo the underlying error text: it can contain the address and headers.
        const code = (err as NodeJS.ErrnoException).code;
        reject(
          new DomainError(
            'unavailable',
            code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH'
              ? 'Tremplin could not be reached. Check that it is running and that the address is right.'
              : 'The connection to Tremplin failed.',
            undefined,
            true,
          ),
        );
      });
      const abort = () => req.destroy(new DomainError('unavailable', 'The request was cancelled.'));
      if (signal) {
        if (signal.aborted) return abort();
        signal.addEventListener('abort', abort, { once: true });
        req.on('close', () => signal.removeEventListener('abort', abort));
      }
      req.end(body);
    });
  }

  function retryAfterMs(h: string | undefined): number {
    if (!h) return DEFAULT_RETRY_AFTER_MS;
    const secs = Number(h);
    if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
    const at = Date.parse(h);
    return Number.isNaN(at) ? DEFAULT_RETRY_AFTER_MS : Math.max(0, at - Date.now());
  }

  /** One JSON-RPC request with a bounded 429 retry that honours Retry-After. */
  async function rpc(
    target: TremplinTarget,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params });
    let waited = 0;
    for (let attempt = 0; ; attempt++) {
      const { url, pinned, hostHeader } = await guard(target);
      const res = await post(url, { ...target, hostHeader }, body, pinned, signal);
      if (res.status === 429) {
        const wait = retryAfterMs(res.retryAfter);
        if (attempt >= maxRetries || waited + wait > maxTotalWaitMs) {
          throw new DomainError(
            'rate_limited',
            `Tremplin is rate-limiting requests. Try again in about ${Math.max(1, Math.ceil(wait / 1000))} seconds.`,
            { retryAfterMs: wait },
            true,
          );
        }
        waited += wait;
        await sleep(wait);
        continue;
      }
      if (res.status >= 300 && res.status < 400) {
        throw new DomainError('provider_error', 'Tremplin answered with a redirect, which is not followed.');
      }
      if (res.status === 401) {
        throw new DomainError('provider_error', 'Tremplin refused the access token. Enter a valid token.');
      }
      if (res.status === 403) {
        throw new DomainError(
          'provider_error',
          /host_not_allowed/i.test(res.body)
            ? 'Tremplin refused the Host header. Set the Host override to 127.0.0.1:8000.'
            : 'Tremplin refused this request (the token may lack permission).',
        );
      }
      if (res.status < 200 || res.status >= 300) {
        throw new DomainError(
          'provider_error',
          `Tremplin answered with HTTP ${res.status}.`,
          undefined,
          res.status >= 500,
        );
      }
      return decodeRpc(res);
    }
  }

  function decodeRpc(res: HttpResult): unknown {
    let text = res.body.trim();
    if (
      /text\/event-stream/i.test(res.contentType) ||
      text.startsWith('event:') ||
      text.startsWith('data:')
    ) {
      const datas = text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      text = datas.at(-1) ?? '';
    }
    let msg: { result?: unknown; error?: { message?: unknown } } | null;
    try {
      msg = JSON.parse(text);
    } catch {
      throw new DomainError('provider_error', 'Tremplin returned an unreadable response.');
    }
    if (!msg || typeof msg !== 'object') {
      throw new DomainError('provider_error', 'Tremplin returned an unreadable response.');
    }
    if (msg.error) {
      const m =
        typeof msg.error.message === 'string' ? stripUntrustedTags(msg.error.message).slice(0, 300) : '';
      throw new DomainError('provider_error', `Tremplin reported an error${m ? `: ${m}` : '.'}`);
    }
    return msg.result;
  }

  function errorText(error: unknown): { code: string | null; message: string } {
    if (typeof error === 'string') return { code: null, message: stripUntrustedTags(error).slice(0, 300) };
    if (error && typeof error === 'object') {
      const e = error as Record<string, unknown>;
      const code = typeof e.code === 'string' ? stripUntrustedTags(e.code).slice(0, 60) : null;
      const msg =
        typeof e.message === 'string'
          ? e.message
          : typeof e.detail === 'string'
            ? e.detail
            : (code ?? 'error');
      return { code, message: stripUntrustedTags(msg).slice(0, 300) };
    }
    return { code: null, message: 'Tremplin reported an error.' };
  }

  return {
    async listTools(target, signal) {
      const result = (await rpc(target, 'tools/list', {}, signal)) as { tools?: unknown } | undefined;
      const tools = (Array.isArray(result?.tools) ? result.tools : [])
        .map((t) => (t && typeof t === 'object' ? (t as { name?: unknown }).name : undefined))
        .filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(n))
        .slice(0, 500)
        .map((name) => ({ name }));
      // The server name is a nicety: a stateless server may not implement initialize, so failures are ignored.
      let serverName: string | undefined;
      try {
        const init = (await rpc(
          target,
          'initialize',
          { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: CLIENT_INFO },
          signal,
        )) as { serverInfo?: { name?: unknown } } | undefined;
        const n = init?.serverInfo?.name;
        if (typeof n === 'string') serverName = stripUntrustedTags(n).slice(0, 80);
      } catch {
        // ignored
      }
      return { ...(serverName && { serverName }), tools };
    },

    async callTool(target, name, args, signal) {
      const result = (await rpc(target, 'tools/call', { name, arguments: args }, signal)) as
        | { content?: unknown; isError?: unknown }
        | undefined;
      const first = Array.isArray(result?.content) ? result.content[0] : undefined;
      const text = first && typeof first === 'object' ? (first as { text?: unknown }).text : undefined;
      if (typeof text !== 'string') {
        throw new DomainError('provider_error', 'Tremplin returned a tool result without text.');
      }
      let parsed: { ok?: unknown; data?: unknown; error?: unknown };
      try {
        parsed = JSON.parse(text);
      } catch {
        if (result?.isError === true) {
          throw new TremplinToolError(name, null, stripUntrustedTags(text).slice(0, 300));
        }
        throw new DomainError('provider_error', 'Tremplin returned an unreadable tool result.');
      }
      // Tremplin's envelope nests the error as {ok:false, data:{error:{code,message,details}}}.
      const errorOf = (p: typeof parsed) => {
        const d = p?.data as { error?: unknown } | undefined;
        return p?.error ?? (d && typeof d === 'object' && 'error' in d ? d.error : undefined);
      };
      if (parsed && typeof parsed === 'object' && parsed.ok === false) {
        const e = errorText(errorOf(parsed));
        throw new TremplinToolError(name, e.code, e.message);
      }
      if (result?.isError === true && !(parsed && typeof parsed === 'object' && parsed.ok === true)) {
        const e = errorText(errorOf(parsed));
        throw new TremplinToolError(name, e.code, e.message);
      }
      const data = parsed && typeof parsed === 'object' && 'ok' in parsed ? parsed.data : parsed;
      return sanitizeTremplinValue(data);
    },
  };
}
