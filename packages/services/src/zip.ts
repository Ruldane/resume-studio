import { crc32 } from 'node:zlib';

/**
 * Minimal, dependency-free ZIP writer (stored entries, UTF-8 names, fixed timestamp). The packet only bundles files
 * that are already compressed (PDF/DOCX) or tiny (TXT/MD), so compression is not worth a dependency, and a fixed
 * timestamp keeps the archive bytes reproducible.
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
const MAX_ENTRIES = 1000;

function u16(n: number) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
}
function u32(n: number) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

/** Rejects names that could escape the extraction folder or carry control characters. */
export function assertSafeZipName(name: string) {
  if (
    !name ||
    name.length > 200 ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.split('/').includes('..') ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    /[\u0000-\u001f]/.test(name)
  )
    throw new Error(`Unsafe archive entry name: ${name.slice(0, 40)}`);
}

export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > MAX_ENTRIES) throw new Error('Too many archive entries.');
  const seen = new Set<string>();
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (c: Uint8Array) => {
    chunks.push(c);
    offset += c.length;
  };
  for (const e of entries) {
    assertSafeZipName(e.name);
    if (seen.has(e.name)) throw new Error(`Duplicate archive entry: ${e.name}`);
    seen.add(e.name);
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    const flags = 0x0800; // UTF-8 names
    const local = [
      u32(0x04034b50),
      u16(20),
      u16(flags),
      u16(0), // stored
      u16(DOS_TIME),
      u16(DOS_DATE),
      u32(crc),
      u32(e.data.length),
      u32(e.data.length),
      u16(name.length),
      u16(0),
      name,
    ];
    const start = offset;
    for (const c of local) push(c);
    push(e.data);
    central.push(
      ...[
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(0),
        u16(DOS_TIME),
        u16(DOS_DATE),
        u32(crc),
        u32(e.data.length),
        u32(e.data.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(start),
        name,
      ],
    );
  }
  const centralStart = offset;
  for (const c of central) push(c);
  const centralSize = offset - centralStart;
  for (const c of [
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralSize),
    u32(centralStart),
    u16(0),
  ])
    push(c);
  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** Reads a stored/deflated ZIP written by `createZip` (used by tests and the packet self-check). */
export function listZipEntries(zip: Uint8Array): Array<{ name: string; size: number; crc: number }> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive.');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: Array<{ name: string; size: number; crc: number }> = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt ZIP directory.');
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    out.push({
      name: dec.decode(zip.subarray(p + 46, p + 46 + nameLen)),
      size: v.getUint32(p + 24, true),
      crc: v.getUint32(p + 16, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
