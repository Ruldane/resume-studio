/**
 * GitHub snapshot import (SPEC §9.2): resolves a ref to an immutable commit SHA through the GitHub REST API and
 * downloads that commit's tarball. No shell, git, npm or script execution; the tarball is parsed in memory by a
 * minimal ustar/pax reader that rejects links and unsafe paths and enforces archive limits.
 */
import { gunzipSync } from 'node:zlib';
import {
  type ArchiveLimits,
  type ArchiveRejection,
  DEFAULT_ARCHIVE_LIMITS,
  pathCollisionKey,
  safeRelativePath,
} from '@resume-studio/security';
import { sha256Hex } from './package';
import type { TreeFile } from './types';

export interface TarReadResult {
  files: TreeFile[];
  rejected: ArchiveRejection[];
}

export interface TarOptions extends Partial<ArchiveLimits> {
  /** Strip this many leading path components (GitHub tarballs wrap everything in `owner-repo-sha/`). */
  stripComponents?: number;
  /** Maximum compressed input size. */
  maxCompressedBytes?: number;
}

function readString(block: Uint8Array, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return new TextDecoder('utf-8').decode(end < 0 ? slice : slice.subarray(0, end));
}

function readOctal(block: Uint8Array, offset: number, length: number): number {
  const first = block[offset] ?? 0;
  if (first & 0x80) throw new Error('Binary (base-256) tar sizes are not supported.');
  const text = readString(block, offset, length).trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error('Malformed octal field in tar header.');
  return Number.parseInt(text, 8);
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = new TextDecoder('utf-8').decode(data);
  let i = 0;
  while (i < text.length) {
    const space = text.indexOf(' ', i);
    if (space < 0) break;
    const len = Number.parseInt(text.slice(i, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, i + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Reads an uncompressed ustar/pax tar archive. Symlinks, hard links and devices are rejected. */
export function readTarSafely(tar: Uint8Array, options: TarOptions = {}): TarReadResult {
  const lim = { ...DEFAULT_ARCHIVE_LIMITS, ...options };
  const strip = options.stripComponents ?? 0;
  const files: TreeFile[] = [];
  const rejected: ArchiveRejection[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let entries = 0;
  let total = 0;
  let paxPath: string | undefined;
  let gnuLongName: string | undefined;

  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : (header[i] ?? 0);
    if (checksum !== readOctal(header, 148, 8)) throw new Error('Tar header checksum mismatch.');
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.byteLength) throw new Error('Tar entry extends past the end of the archive.');
    offset = dataStart + Math.ceil(size / 512) * 512;
    const data = tar.subarray(dataStart, dataEnd);

    if (type === 'x') {
      paxPath = parsePax(data).path;
      continue;
    }
    if (type === 'g') continue; // global pax header (GitHub stores the commit id here)
    if (type === 'L') {
      gnuLongName = readString(data, 0, data.byteLength);
      continue;
    }
    if (++entries > lim.maxEntries) throw new Error(`Tar archive has more than ${lim.maxEntries} entries.`);

    const prefix = readString(header, 345, 155);
    const shortName = readString(header, 0, 100);
    let name = paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${shortName}` : shortName);
    paxPath = undefined;
    gnuLongName = undefined;
    if (strip > 0) {
      const parts = name.split('/');
      if (parts.length <= strip) continue;
      name = parts.slice(strip).join('/');
    }
    if (name === '' || name === '/') continue;

    if (type === '5') continue;
    if (type === '1' || type === '2') {
      rejected.push({
        path: name,
        reason: type === '2' ? 'symbolic links are not allowed' : 'hard links are not allowed',
      });
      continue;
    }
    if (type !== '0' && type !== '\0' && type !== '7') {
      rejected.push({ path: name, reason: `unsupported tar entry type "${type}"` });
      continue;
    }
    const safe = safeRelativePath(name);
    if (!safe.ok) {
      rejected.push({ path: name, reason: safe.reason });
      continue;
    }
    const key = pathCollisionKey(safe.path);
    if (seen.has(key)) {
      rejected.push({ path: name, reason: 'duplicate path after normalisation' });
      continue;
    }
    seen.add(key);
    if (size > lim.maxEntryBytes) {
      rejected.push({ path: name, reason: `entry exceeds ${lim.maxEntryBytes} bytes` });
      continue;
    }
    total += size;
    if (total > lim.maxTotalBytes) throw new Error(`Tar archive expands beyond ${lim.maxTotalBytes} bytes.`);
    files.push({ path: safe.path, data: data.slice() });
  }
  return { files, rejected };
}

/** Gunzips with a hard output cap, then reads the tar. */
export function readTarGzSafely(bytes: Uint8Array, options: TarOptions = {}): TarReadResult {
  const lim = { ...DEFAULT_ARCHIVE_LIMITS, ...options };
  const maxCompressed = options.maxCompressedBytes ?? lim.maxTotalBytes;
  if (bytes.byteLength > maxCompressed) throw new Error(`Compressed archive exceeds ${maxCompressed} bytes.`);
  // Tar adds 512-byte headers and padding per entry; allow for that overhead on top of the content cap.
  const cap = lim.maxTotalBytes + (lim.maxEntries + 4) * 1024;
  let tar: Buffer;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: cap });
  } catch {
    throw new Error('Archive could not be decompressed within the size limit.');
  }
  if (
    tar.byteLength / Math.max(bytes.byteLength, 1) > Math.max(lim.maxCompressionRatio, 1) &&
    tar.byteLength > 1024 * 1024
  ) {
    throw new Error('Archive compression ratio is suspicious (possible decompression bomb).');
  }
  return readTarSafely(new Uint8Array(tar.buffer, tar.byteOffset, tar.byteLength), options);
}

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; redirect?: 'manual' | 'follow' | 'error' },
) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface GithubSnapshotRequest {
  owner: string;
  repo: string;
  /** Branch, tag or commit SHA. Always resolved to a full commit SHA before download. */
  ref: string;
  /** Optional sub-directory of the repository to keep (e.g. "skills"). */
  subdirectory?: string;
  /** Injectable fetch (defaults to global fetch). Tests never need network. */
  fetch?: FetchLike;
  /** Optional GitHub token. Never logged or included in results. */
  token?: string;
  limits?: Partial<ArchiveLimits>;
}

export interface GithubSnapshot {
  owner: string;
  repo: string;
  requestedRef: string;
  sha: string;
  /** sha256 of the downloaded tarball bytes (immutable archive hash). */
  archiveSha256: string;
  sourceUrl: string;
  files: TreeFile[];
  rejected: ArchiveRejection[];
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
const ALLOWED_DOWNLOAD_HOSTS = new Set(['api.github.com', 'codeload.github.com']);

/** Parses `https://github.com/owner/repo[/tree/ref[/sub/dir]]`. */
export function parseGithubUrl(
  url: string,
): { owner: string; repo: string; ref?: string; subdirectory?: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port)
    return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const [owner, rawRepo, kind, ref, ...rest] = parts;
  const repo = rawRepo?.replace(/\.git$/, '');
  if (!owner || !repo || !OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return null;
  const out: { owner: string; repo: string; ref?: string; subdirectory?: string } = { owner, repo };
  if (kind === 'tree' && ref) {
    out.ref = ref;
    if (rest.length > 0) out.subdirectory = rest.join('/');
  }
  return out;
}

async function readCapped(res: Awaited<ReturnType<FetchLike>>, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > max) throw new Error(`Download exceeds ${max} bytes.`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > max) throw new Error(`Download exceeds ${max} bytes.`);
  return buf;
}

/** Downloads an immutable snapshot of a public (or token-authorised) GitHub repository at a resolved commit. */
export async function fetchGithubRepoSnapshot(request: GithubSnapshotRequest): Promise<GithubSnapshot> {
  const { owner, repo, ref } = request;
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..')
    throw new Error('Invalid GitHub owner or repository name.');
  if (!ref || ref.length > 255 || /[\s\\]|\.\./.test(ref)) throw new Error('Invalid Git ref.');
  const doFetch: FetchLike = request.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'resume-studio-skill-import',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (request.token) baseHeaders.Authorization = `Bearer ${request.token}`;
  const api = `https://api.github.com/repos/${owner}/${repo}`;

  let sha = ref.toLowerCase();
  if (!SHA.test(sha)) {
    const res = await doFetch(`${api}/commits/${encodeURIComponent(ref)}`, {
      headers: { ...baseHeaders, Accept: 'application/vnd.github.sha' },
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`Could not resolve ref "${ref}" (HTTP ${res.status}).`);
    sha = (await res.text()).trim().toLowerCase();
    if (!SHA.test(sha)) throw new Error('GitHub did not return a commit SHA.');
  }

  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...request.limits };
  let url = `${api}/tarball/${sha}`;
  let bytes: Uint8Array | null = null;
  for (let hop = 0; hop < 3 && bytes === null; hop++) {
    const host = new URL(url).hostname;
    if (!ALLOWED_DOWNLOAD_HOSTS.has(host) || new URL(url).protocol !== 'https:')
      throw new Error(`Refusing to download from ${host}.`);
    // Credentials are only sent to api.github.com, never forwarded across redirects.
    const headers: Record<string, string> =
      host === 'api.github.com'
        ? { ...baseHeaders, Accept: 'application/vnd.github+json' }
        : { 'User-Agent': 'resume-studio-skill-import' };
    const res = await doFetch(url, { headers, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error('Redirect without location.');
      url = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Tarball download failed (HTTP ${res.status}).`);
    bytes = await readCapped(res, limits.maxTotalBytes);
  }
  if (bytes === null) throw new Error('Too many redirects while downloading the tarball.');

  const tar = readTarGzSafely(bytes, { ...limits, stripComponents: 1 });
  let files = tar.files;
  if (request.subdirectory) {
    const sub = safeRelativePath(request.subdirectory);
    if (!sub.ok) throw new Error(`Invalid subdirectory: ${sub.reason}`);
    const inside = files
      .filter((f) => f.path.startsWith(`${sub.path}/`))
      .map((f) => ({ path: f.path.slice(sub.path.length + 1), data: f.data }));
    // Keep the repository-root license so pack-level attribution survives sub-directory imports.
    const rootLicense = files.filter(
      (f) => !f.path.includes('/') && /^(license|licence|copying)(\.(md|txt))?$/i.test(f.path),
    );
    files = [
      ...inside,
      ...rootLicense.filter((l) => !inside.some((f) => f.path.toLowerCase() === l.path.toLowerCase())),
    ];
  }
  return {
    owner,
    repo,
    requestedRef: ref,
    sha,
    archiveSha256: sha256Hex(bytes),
    sourceUrl: `https://github.com/${owner}/${repo}/tree/${sha}${request.subdirectory ? `/${request.subdirectory}` : ''}`,
    files,
    rejected: tar.rejected,
  };
}
