/**
 * Archive safety (SPEC §18.1 "Files/templates", §9.2 safe import).
 *
 * A dependency-free, bounded ZIP reader built on node:zlib. It never writes to disk, never follows links and
 * enforces entry-count, per-entry size, total size and compression-ratio limits *before and during*
 * decompression (inflate is capped with `maxOutputLength`, so a lying header cannot expand past the cap).
 *
 * Paths are normalised with {@link safeRelativePath}; absolute paths, drive letters, UNC paths, backslashes,
 * `..` traversal, control characters, Windows device names and duplicate (case/Unicode-insensitive) paths are
 * rejected. Symlinks and other non-regular entries (detected from UNIX mode bits) are rejected.
 */
import { crc32, inflateRawSync } from 'node:zlib';

export interface ArchiveLimits {
  /** Maximum number of entries (files + directories) in the archive. */
  maxEntries: number;
  /** Maximum total uncompressed bytes of accepted files. */
  maxTotalBytes: number;
  /** Maximum uncompressed bytes of a single file. */
  maxEntryBytes: number;
  /** Maximum uncompressed/compressed ratio for entries larger than `ratioFloorBytes`. */
  maxCompressionRatio: number;
  /** Entries smaller than this are exempt from the ratio check (tiny repetitive files compress very well). */
  ratioFloorBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: Readonly<ArchiveLimits> = Object.freeze({
  maxEntries: 500,
  maxTotalBytes: 20 * 1024 * 1024,
  maxEntryBytes: 5 * 1024 * 1024,
  maxCompressionRatio: 100,
  ratioFloorBytes: 4096,
});

export interface ArchiveFile {
  path: string;
  data: Uint8Array;
}

export interface ArchiveRejection {
  path: string;
  reason: string;
}

export interface SafeArchiveResult {
  files: ArchiveFile[];
  rejected: ArchiveRejection[];
}

/** Thrown when the archive as a whole is malformed or exceeds archive-level limits. */
export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly code: 'malformed' | 'too_many_entries' | 'total_size_exceeded' | 'unsupported',
  ) {
    super(message);
    this.name = 'ArchiveError';
  }
}

export type SafePathResult = { ok: true; path: string; isDirectory: boolean } | { ok: false; reason: string };

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what we reject.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const BIDI_OR_ZERO_WIDTH = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const MAX_PATH_LENGTH = 512;
const MAX_SEGMENT_LENGTH = 255;

/**
 * Validates and normalises an untrusted archive/upload path into a safe POSIX relative path.
 * Empty and `.` segments are collapsed; anything that could escape the root or alias another path is rejected.
 */
export function safeRelativePath(input: string): SafePathResult {
  if (typeof input !== 'string' || input.length === 0) return { ok: false, reason: 'empty path' };
  if (input.length > MAX_PATH_LENGTH) return { ok: false, reason: 'path too long' };
  if (CONTROL_CHARS.test(input)) return { ok: false, reason: 'control character in path' };
  if (BIDI_OR_ZERO_WIDTH.test(input))
    return { ok: false, reason: 'invisible or bidirectional character in path' };
  if (input.includes('\\')) return { ok: false, reason: 'backslash in path' };
  if (input.startsWith('/')) return { ok: false, reason: 'absolute path' };
  if (/^[A-Za-z]:/.test(input)) return { ok: false, reason: 'drive letter in path' };
  if (input.startsWith('~')) return { ok: false, reason: 'home-relative path' };
  const isDirectory = input.endsWith('/');
  const segments: string[] = [];
  for (const raw of input.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') return { ok: false, reason: 'path traversal (..)' };
    if (raw.includes(':')) return { ok: false, reason: 'colon in path segment' };
    if (raw.length > MAX_SEGMENT_LENGTH) return { ok: false, reason: 'path segment too long' };
    if (/[. ]$/.test(raw)) return { ok: false, reason: 'path segment ends with dot or space' };
    if (WINDOWS_DEVICE.test(raw)) return { ok: false, reason: 'reserved device name in path' };
    segments.push(raw.normalize('NFC'));
  }
  if (segments.length === 0) return { ok: false, reason: 'empty path' };
  return { ok: true, path: segments.join('/'), isDirectory };
}

/** Key used to detect paths that would collide on case-insensitive or Unicode-normalising file systems. */
export function pathCollisionKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}
function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function decodeName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // Legacy names: accept ASCII, otherwise decode as latin1 (CP437 is close enough for rejection purposes).
  return new TextDecoder('latin1').decode(bytes);
}

function findEndOfCentralDirectory(view: DataView): number {
  const min = Math.max(0, view.byteLength - (0xffff + 22));
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (u32(view, i) === 0x06054b50) return i;
  }
  return -1;
}

/**
 * Reads a ZIP archive from memory with strict limits. Archive-level violations throw {@link ArchiveError};
 * entry-level violations are reported in `rejected` and the entry is skipped. Directories are not returned.
 */
export function readZipSafely(bytes: Uint8Array, limits: Partial<ArchiveLimits> = {}): SafeArchiveResult {
  const lim: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  if (bytes.byteLength < 22) throw new ArchiveError('Not a ZIP archive (too small).', 'malformed');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0)
    throw new ArchiveError('Not a ZIP archive (end of central directory not found).', 'malformed');
  const diskNumber = u16(view, eocd + 4);
  const entryCount = u16(view, eocd + 10);
  const cdSize = u32(view, eocd + 12);
  const cdOffset = u32(view, eocd + 16);
  if (diskNumber !== 0) throw new ArchiveError('Multi-disk ZIP archives are not supported.', 'unsupported');
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ArchiveError('ZIP64 archives are not supported for skill imports.', 'unsupported');
  }
  if (entryCount > lim.maxEntries) {
    throw new ArchiveError(
      `Archive has ${entryCount} entries; the limit is ${lim.maxEntries}.`,
      'too_many_entries',
    );
  }
  if (cdOffset + cdSize > eocd)
    throw new ArchiveError('Central directory lies outside the archive.', 'malformed');

  const files: ArchiveFile[] = [];
  const rejected: ArchiveRejection[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  let declaredTotal = 0;
  let p = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (p + 46 > eocd || u32(view, p) !== 0x02014b50) {
      throw new ArchiveError('Corrupt central directory entry.', 'malformed');
    }
    const versionMadeBy = u16(view, p + 4);
    const flags = u16(view, p + 8);
    const method = u16(view, p + 10);
    const expectedCrc = u32(view, p + 16);
    const compressedSize = u32(view, p + 20);
    const uncompressedSize = u32(view, p + 24);
    const nameLength = u16(view, p + 28);
    const extraLength = u16(view, p + 30);
    const commentLength = u16(view, p + 32);
    const externalAttrs = u32(view, p + 38);
    const localOffset = u32(view, p + 42);
    if (p + 46 + nameLength > eocd) throw new ArchiveError('Corrupt central directory name.', 'malformed');
    const rawName = decodeName(bytes.subarray(p + 46, p + 46 + nameLength), (flags & 0x0800) !== 0);
    p += 46 + nameLength + extraLength + commentLength;

    const reject = (reason: string) => rejected.push({ path: rawName, reason });

    const hostOs = versionMadeBy >>> 8;
    const unixMode = hostOs === 3 ? (externalAttrs >>> 16) & 0xffff : 0;
    const fileType = unixMode & S_IFMT;
    if (fileType === S_IFLNK) {
      reject('symbolic link entries are not allowed');
      continue;
    }
    const safe = safeRelativePath(rawName);
    if (!safe.ok) {
      reject(safe.reason);
      continue;
    }
    const isDirectory =
      safe.isDirectory || fileType === S_IFDIR || (hostOs === 0 && (externalAttrs & 0x10) !== 0);
    if (isDirectory) continue;
    if (fileType !== 0 && fileType !== S_IFREG) {
      reject('special file entries are not allowed');
      continue;
    }
    const key = pathCollisionKey(safe.path);
    if (seen.has(key)) {
      reject('duplicate path after normalisation');
      continue;
    }
    seen.add(key);
    if ((flags & 0x0001) !== 0) {
      reject('encrypted entries are not supported');
      continue;
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      reject('ZIP64 entries are not supported');
      continue;
    }
    if (uncompressedSize > lim.maxEntryBytes) {
      reject(`entry exceeds ${lim.maxEntryBytes} bytes uncompressed`);
      continue;
    }
    if (
      uncompressedSize > lim.ratioFloorBytes &&
      uncompressedSize / Math.max(compressedSize, 1) > lim.maxCompressionRatio
    ) {
      reject(`compression ratio exceeds ${lim.maxCompressionRatio}:1 (possible zip bomb)`);
      continue;
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > lim.maxTotalBytes) {
      throw new ArchiveError(
        `Archive expands beyond ${lim.maxTotalBytes} bytes uncompressed (possible zip bomb).`,
        'total_size_exceeded',
      );
    }

    if (localOffset + 30 > bytes.byteLength || u32(view, localOffset) !== 0x04034b50) {
      reject('corrupt local file header');
      continue;
    }
    const localNameLength = u16(view, localOffset + 26);
    const localExtraLength = u16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.byteLength) {
      reject('entry data lies outside the archive');
      continue;
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        reject('stored entry size mismatch');
        continue;
      }
      data = compressed.slice();
    } else if (method === 8) {
      try {
        // Cap output at the declared size + 1 so a header that under-declares cannot expand unbounded.
        const out = inflateRawSync(compressed, {
          maxOutputLength: Math.min(lim.maxEntryBytes, uncompressedSize) + 1,
        });
        data = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
      } catch {
        reject('decompression failed or exceeded the size limit');
        continue;
      }
    } else {
      reject(`unsupported compression method ${method}`);
      continue;
    }
    if (data.byteLength !== uncompressedSize) {
      reject('declared size does not match decompressed size');
      continue;
    }
    if (crc32(data) >>> 0 !== expectedCrc >>> 0) {
      reject('CRC mismatch');
      continue;
    }
    totalBytes += data.byteLength;
    if (totalBytes > lim.maxTotalBytes) {
      throw new ArchiveError(
        `Archive expands beyond ${lim.maxTotalBytes} bytes uncompressed.`,
        'total_size_exceeded',
      );
    }
    files.push({ path: safe.path, data });
  }
  return { files, rejected };
}
