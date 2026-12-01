/**
 * SSRF-safe fetching for untrusted URLs (job pages, portfolio links, skill/MCP-provided URLs) — SPEC §18.1 "URL safety".
 *
 * Controls (OWASP SSRF prevention):
 * - http(s) only, no userinfo, allowed ports 80/443 (+ explicitly configured), URL normalized by the WHATWG parser
 *   (which canonicalizes decimal/octal/hex/short IPv4 forms such as http://2130706433/ and http://0x7f.1/).
 * - Every resolved address (all A/AAAA records) must be public unicast; loopback, RFC1918, link-local (incl. cloud
 *   metadata 169.254.169.254), CGNAT, multicast, unspecified, reserved, ULA, IPv4-mapped/NAT64/6to4 to internal, etc.
 *   are rejected. Any internal address in the answer set rejects the whole host.
 * - DNS-rebinding defense: the host is resolved exactly once per hop, validated, and the socket is pinned to the
 *   validated address set through a custom `lookup` (node:http/https). Host header and TLS SNI keep the original name.
 * - Redirects are handled manually; each hop's URL and resolved IPs are re-validated; Authorization / Cookie /
 *   Proxy-Authorization are stripped after the first redirect.
 * - Overall timeout, streaming byte cap (also applied after decompression), content-type allowlist.
 *
 * Local model providers (Ollama, custom endpoints) never go through this path: see isAllowedLocalProviderEndpoint.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { type Readable, Transform } from 'node:stream';
import zlib from 'node:zlib';
import ipaddr from 'ipaddr.js';

// ---------------------------------------------------------------------------------------------------------------
// Errors

export type UnsafeUrlCode =
  | 'invalid_url'
  | 'scheme_not_allowed'
  | 'credentials_in_url'
  | 'port_not_allowed'
  | 'blocked_host'
  | 'blocked_address'
  | 'dns_failure'
  | 'too_many_redirects'
  | 'redirect_invalid';

export type FetchLimitCode = 'timeout' | 'too_large' | 'content_type_not_allowed' | 'unsupported_encoding';

/** Base class. Messages are safe to show to users: they never echo query strings, headers or bodies. */
export class SafeFetchError extends Error {
  override name = 'SafeFetchError';
  constructor(
    readonly code: UnsafeUrlCode | FetchLimitCode | 'network_error' | 'aborted',
    message: string,
  ) {
    super(message);
  }
}

export class UnsafeUrlError extends SafeFetchError {
  override name = 'UnsafeUrlError';
  declare readonly code: UnsafeUrlCode;
}

export class FetchLimitError extends SafeFetchError {
  override name = 'FetchLimitError';
  declare readonly code: FetchLimitCode;
}

// ---------------------------------------------------------------------------------------------------------------
// Address classification

/**
 * True only for globally routable unicast addresses. Unknown/invalid strings, zone-scoped addresses and every
 * special-purpose range return false. IPv4-mapped IPv6 is judged by its embedded IPv4 address.
 */
export function isPublicAddress(address: string): boolean {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  if (isIP(bare) === 0) return false;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(bare);
  } catch {
    return false;
  }
  if (parsed.kind() === 'ipv6') {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) return v6.toIPv4Address().range() === 'unicast';
    // ::/96 (deprecated IPv4-compatible) – never legitimate for outbound fetches.
    const parts = v6.parts;
    if (parts.slice(0, 6).every((p) => p === 0)) return false;
    return v6.range() === 'unicast';
  }
  return (parsed as ipaddr.IPv4).range() === 'unicast';
}

/**
 * True for loopback and private-network addresses only (127/8, ::1, RFC1918, unique-local fc00::/7). Link-local
 * (cloud metadata 169.254.169.254), CGNAT, public, reserved and invalid addresses are false. This is the inverse
 * trust direction of `isPublicAddress`, used for services that must stay on the machine or LAN (e.g. a local
 * speech-to-text server). IPv4-mapped IPv6 is judged by its embedded IPv4 address.
 */
export function isLocalNetworkAddress(address: string): boolean {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  if (isIP(bare) === 0) return false;
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(bare);
  } catch {
    return false;
  }
  if (parsed.kind() === 'ipv6') {
    const v6 = parsed as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      const r = v6.toIPv4Address().range();
      return r === 'loopback' || r === 'private';
    }
    const r = v6.range();
    return r === 'loopback' || r === 'uniqueLocal';
  }
  const r = (parsed as ipaddr.IPv4).range();
  return r === 'loopback' || r === 'private';
}

// ---------------------------------------------------------------------------------------------------------------
// URL validation

export interface UrlPolicyOptions {
  /** Extra ports allowed in addition to 80 and 443. */
  allowedPorts?: readonly number[];
}

const MAX_URL_LENGTH = 4096;

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, '');
  if (h === '' || !h.includes('.')) return true; // single-label names resolve via internal search domains
  if (h === 'localhost' || h.endsWith('.localhost') || h === 'localhost.localdomain') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa') || h.endsWith('.lan'))
    return true;
  if (h === 'metadata.google.internal' || h === 'instance-data' || h.endsWith('.in-addr.arpa')) return true;
  if (h.endsWith('.ip6.arpa')) return true;
  return false;
}

/**
 * Validates and normalizes an untrusted URL (synchronous checks only; DNS is checked by resolveAndCheck/safeFetch).
 * Returns the normalized URL with the fragment removed.
 */
export function assertSafeUrl(input: string | URL, options: UrlPolicyOptions = {}): URL {
  const raw = typeof input === 'string' ? input.trim() : input?.href;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    throw new UnsafeUrlError('invalid_url', 'The URL is missing, too long or invalid.');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('invalid_url', 'The URL is not a valid absolute URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('scheme_not_allowed', 'Only http and https URLs can be fetched.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new UnsafeUrlError('credentials_in_url', 'URLs containing credentials are not allowed.');
  }
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  const allowed = new Set<number>([80, 443, ...(options.allowedPorts ?? [])]);
  if (!allowed.has(port)) {
    throw new UnsafeUrlError('port_not_allowed', `Port ${port} is not allowed for web fetching.`);
  }
  const host = stripBrackets(url.hostname);
  if (isIP(host) !== 0) {
    if (!isPublicAddress(host)) {
      throw new UnsafeUrlError(
        'blocked_address',
        'Requests to private, loopback, link-local, metadata or reserved addresses are not allowed.',
      );
    }
  } else if (isBlockedHostname(host)) {
    throw new UnsafeUrlError(
      'blocked_host',
      'This host name refers to a local or internal network and is blocked.',
    );
  }
  url.hash = '';
  return url;
}

// ---------------------------------------------------------------------------------------------------------------
// DNS

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type Resolver = (hostname: string) => Promise<readonly { address: string; family: number }[]>;

/** Test-only escape hatch. Rejected when NODE_ENV=production. Never wire this to user or job input. */
export type AllowPrivateForTest = (address: string, hostname: string) => boolean;

export interface ResolveOptions {
  resolver?: Resolver;
  allowPrivateForTest?: AllowPrivateForTest;
}

const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

function guardTestHook(hook: AllowPrivateForTest | undefined): void {
  if (hook && process.env.NODE_ENV === 'production') {
    throw new Error('allowPrivateForTest must not be used in production.');
  }
}

/** Resolves all addresses for a host and rejects if ANY is not a public unicast address. */
export async function resolveAndCheck(
  hostname: string,
  options: ResolveOptions = {},
): Promise<ResolvedAddress[]> {
  guardTestHook(options.allowPrivateForTest);
  const host = stripBrackets(hostname).replace(/\.+$/, '');
  const literal = isIP(host);
  if (literal !== 0) {
    if (!isPublicAddress(host)) {
      throw new UnsafeUrlError(
        'blocked_address',
        'The address is private, loopback, link-local or reserved.',
      );
    }
    return [{ address: host, family: literal as 4 | 6 }];
  }
  let answers: readonly { address: string; family: number }[];
  try {
    answers = await (options.resolver ?? defaultResolver)(host);
  } catch {
    throw new UnsafeUrlError('dns_failure', 'The host name could not be resolved.');
  }
  if (!answers || answers.length === 0) {
    throw new UnsafeUrlError('dns_failure', 'The host name did not resolve to any address.');
  }
  const out: ResolvedAddress[] = [];
  for (const a of answers) {
    const fam = isIP(a.address);
    const ok =
      fam !== 0 && (isPublicAddress(a.address) || (options.allowPrivateForTest?.(a.address, host) ?? false));
    if (!ok) {
      throw new UnsafeUrlError(
        'blocked_address',
        'The host resolves to a private, loopback, link-local, metadata or reserved address.',
      );
    }
    out.push({ address: a.address, family: fam as 4 | 6 });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Fetch

export interface SafeFetchOptions extends UrlPolicyOptions, ResolveOptions {
  /** Maximum decoded body size. Default 5 MiB. */
  maxBytes?: number;
  /** Overall deadline for all hops, DNS and body. Default 15000 ms. */
  timeoutMs?: number;
  /** Default 5. */
  maxRedirects?: number;
  /** Allowed media types, e.g. ['text/html', 'text/*']. Default: HTML, XHTML and plain text. */
  accept?: readonly string[];
  userAgent?: string;
  /** Extra request headers. Authorization/Cookie are dropped after any redirect. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  /** Lower-case media type without parameters, e.g. "text/html". */
  contentType: string;
  charset: string | undefined;
  body: Uint8Array;
  text(): string;
  /** Each followed redirect target, in order. */
  redirects: string[];
}

export const DEFAULT_FETCH_ACCEPT = ['text/html', 'application/xhtml+xml', 'text/plain'] as const;
export const DEFAULT_USER_AGENT = 'ResumeStudio/0.1 (job-page-ingestion)';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);
const FORBIDDEN_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'accept-encoding',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-connection',
]);

function parseContentType(header: string | undefined): { type: string; charset: string | undefined } {
  if (!header) return { type: '', charset: undefined };
  const [type, ...params] = header.split(';');
  let charset: string | undefined;
  for (const p of params) {
    const m = /^\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(p);
    if (m) charset = m[1]!.toLowerCase();
  }
  return { type: (type ?? '').trim().toLowerCase(), charset };
}

function contentTypeAllowed(type: string, accept: readonly string[]): boolean {
  if (!type) return false;
  return accept.some((a) => {
    const want = a.trim().toLowerCase();
    if (want === '*/*') return true;
    if (want.endsWith('/*')) return type.startsWith(want.slice(0, -1));
    return want === type;
  });
}

function decodeText(body: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

type LookupCallback = (
  err: Error | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/** A `lookup` that never touches DNS: it only hands back the already-validated address set. */
function pinnedLookup(addresses: ResolvedAddress[]) {
  return (_hostname: string, options: unknown, callback?: LookupCallback) => {
    const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
    const opts = (typeof options === 'object' && options !== null ? options : {}) as {
      all?: boolean;
      family?: number;
    };
    const pool =
      opts.family === 4 || opts.family === 6 ? addresses.filter((a) => a.family === opts.family) : addresses;
    const list = pool.length > 0 ? pool : addresses;
    if (opts.all)
      cb(
        null,
        list.map((a) => ({ address: a.address, family: a.family })),
      );
    else cb(null, list[0]!.address, list[0]!.family);
  };
}

interface HopResult {
  res: IncomingMessage;
}

function requestOnce(
  url: URL,
  addresses: ResolvedAddress[],
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<HopResult> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const hostname = stripBrackets(url.hostname);
    const mod = isHttps ? https : http;
    const req = mod.request({
      protocol: url.protocol,
      hostname,
      port: url.port === '' ? undefined : Number(url.port),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers,
      agent: false,
      lookup: pinnedLookup(addresses) as never,
      ...(isHttps && isIP(hostname) === 0 ? { servername: hostname } : {}),
    });
    const onAbort = () => req.destroy(new SafeFetchError('aborted', 'aborted'));
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    req.once('response', (res) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ res });
    });
    req.once('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.end();
  });
}

function decodeStream(res: IncomingMessage): Readable {
  const enc = (res.headers['content-encoding'] ?? 'identity').toString().trim().toLowerCase();
  switch (enc) {
    case '':
    case 'identity':
      return res;
    case 'gzip':
    case 'x-gzip':
      return res.pipe(zlib.createGunzip());
    case 'deflate':
      return res.pipe(zlib.createInflate());
    case 'br':
      return res.pipe(zlib.createBrotliDecompress());
    default:
      res.destroy();
      throw new FetchLimitError('unsupported_encoding', 'The response uses an unsupported content encoding.');
  }
}

function readCapped(res: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let stream: Readable;
    try {
      stream = decodeStream(res);
    } catch (err) {
      reject(err);
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (err: Error | null, value?: Uint8Array) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      if (err) {
        res.destroy();
        if (stream !== res) stream.destroy();
        reject(err);
      } else resolve(value!);
    };
    const onAbort = () => finish(new SafeFetchError('aborted', 'aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        total += chunk.length;
        if (total > maxBytes) {
          cb();
          finish(new FetchLimitError('too_large', `The response exceeds the ${maxBytes}-byte limit.`));
          return;
        }
        chunks.push(chunk);
        cb();
      },
    });
    stream.on('error', (e) => finish(e));
    counter.on('error', (e) => finish(e));
    counter.on('finish', () => finish(null, new Uint8Array(Buffer.concat(chunks))));
    stream.pipe(counter);
  });
}

/**
 * Fetches an untrusted URL with SSRF protections, DNS pinning, manual redirect re-validation, size/time limits and a
 * content-type allowlist. Non-2xx statuses are returned (not thrown) so callers can report them.
 */
export async function safeFetch(
  input: string | URL,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  guardTestHook(options.allowPrivateForTest);
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const accept = options.accept ?? DEFAULT_FETCH_ACCEPT;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const external = options.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  const signal = controller.signal;

  const mapError = (err: unknown): Error => {
    if (signal.aborted) {
      return external?.aborted
        ? new SafeFetchError('aborted', 'The request was cancelled.')
        : new FetchLimitError('timeout', `The request did not complete within ${timeoutMs} ms.`);
    }
    if (err instanceof SafeFetchError) return err;
    return new SafeFetchError('network_error', 'The page could not be fetched (network error).');
  };

  const raceAbort = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(new SafeFetchError('aborted', 'aborted'));
      const onAbort = () => reject(new SafeFetchError('aborted', 'aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    const key = k.toLowerCase();
    if (FORBIDDEN_HEADERS.has(key) || /[\r\n]/.test(v)) continue;
    headers[key] = v;
  }
  headers['user-agent'] = options.userAgent ?? headers['user-agent'] ?? DEFAULT_USER_AGENT;
  headers.accept = accept.join(', ');
  headers['accept-encoding'] = 'gzip, deflate, br';

  try {
    let current = assertSafeUrl(input, options);
    const redirects: string[] = [];
    for (;;) {
      const addresses = await raceAbort(
        resolveAndCheck(current.hostname, {
          resolver: options.resolver,
          allowPrivateForTest: options.allowPrivateForTest,
        }),
      );
      const { res } = await requestOnce(current, addresses, headers, signal);
      const status = res.statusCode ?? 0;

      if (REDIRECT_STATUSES.has(status)) {
        const location = res.headers.location;
        res.destroy();
        if (!location)
          throw new UnsafeUrlError('redirect_invalid', 'The server sent a redirect without a location.');
        if (redirects.length >= maxRedirects) {
          throw new UnsafeUrlError('too_many_redirects', `More than ${maxRedirects} redirects.`);
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new UnsafeUrlError('redirect_invalid', 'The server redirected to an invalid URL.');
        }
        current = assertSafeUrl(next, options);
        for (const h of CREDENTIAL_HEADERS) delete headers[h];
        redirects.push(current.href);
        continue;
      }

      const { type, charset } = parseContentType(res.headers['content-type']);
      if (!contentTypeAllowed(type, accept)) {
        res.destroy();
        throw new FetchLimitError(
          'content_type_not_allowed',
          `The content type "${type || 'unknown'}" is not accepted for this fetch.`,
        );
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy();
        throw new FetchLimitError('too_large', `The response exceeds the ${maxBytes}-byte limit.`);
      }
      const body = await readCapped(res, maxBytes, signal);
      const finalUrl = current.href;
      return {
        finalUrl,
        status,
        contentType: type,
        charset,
        body,
        text: () => decodeText(body, charset),
        redirects,
      };
    }
  } catch (err) {
    throw mapError(err);
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Local provider allowlist (separate trust path)

export interface HostPort {
  host: string;
  port: number;
}

/** Parses "host:port,host:port,[::1]:11434" (ALLOW_LOCAL_PROVIDER_HOSTS). Invalid entries are skipped. */
export function parseHostPortAllowlist(value: string | undefined | null): HostPort[] {
  if (!value) return [];
  const out: HostPort[] = [];
  for (const entry of value.split(',')) {
    const item = entry.trim().toLowerCase();
    if (!item) continue;
    let host: string;
    let portStr: string;
    if (item.startsWith('[')) {
      const end = item.indexOf(']:');
      if (end < 0) continue;
      host = item.slice(1, end);
      portStr = item.slice(end + 2);
    } else {
      const idx = item.lastIndexOf(':');
      if (idx <= 0) continue;
      host = item.slice(0, idx);
      portStr = item.slice(idx + 1);
      if (host.includes(':')) continue;
    }
    if (!/^\d{1,5}$/.test(portStr)) continue;
    const port = Number(portStr);
    if (port < 1 || port > 65535 || !host) continue;
    out.push({ host: host.replace(/\.+$/, ''), port });
  }
  return out;
}

export function localProviderAllowlistFromEnv(
  env: Record<string, string | undefined> = process.env,
): HostPort[] {
  return parseHostPortAllowlist(env.ALLOW_LOCAL_PROVIDER_HOSTS);
}

/**
 * Admin-configured path for local model providers (e.g. Ollama). Exact host+port match against the allowlist; http(s)
 * only; no credentials. This must only be used for provider configuration created by an administrator — never for job
 * URLs, portfolio links, skill-supplied or model-supplied URLs, which must use safeFetch.
 */
export function isAllowedLocalProviderEndpoint(
  url: string | URL,
  allowlist: string | readonly HostPort[] | undefined,
): boolean {
  const list =
    typeof allowlist === 'string' || allowlist === undefined ? parseHostPortAllowlist(allowlist) : allowlist;
  if (list.length === 0) return false;
  let u: URL;
  try {
    u = new URL(typeof url === 'string' ? url : url.href);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username !== '' || u.password !== '') return false;
  const host = stripBrackets(u.hostname).toLowerCase().replace(/\.+$/, '');
  const port = u.port === '' ? (u.protocol === 'https:' ? 443 : 80) : Number(u.port);
  return list.some((e) => e.host.toLowerCase() === host && e.port === port);
}
