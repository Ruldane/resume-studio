/** Test-only helpers: build ZIP and tar archives byte-by-byte so tests control every header field. */
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

export interface ZipEntrySpec {
  name: string;
  data?: Uint8Array | string;
  method?: 'store' | 'deflate';
  /** UNIX mode (e.g. 0o120777 for a symlink). When set, the entry is marked as created on UNIX. */
  unixMode?: number;
  /** Override the declared uncompressed size (to simulate lying headers). */
  declaredSize?: number;
}

const enc = new TextEncoder();

export function makeZip(entries: ZipEntrySpec[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const raw = typeof e.data === 'string' ? enc.encode(e.data) : (e.data ?? new Uint8Array());
    const method = e.method === 'deflate' ? 8 : 0;
    const body = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const crc = crc32(raw) >>> 0;
    const size = e.declaredSize ?? raw.byteLength;
    const local = new Uint8Array(30 + name.byteLength + body.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.byteLength, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.byteLength, true);
    local.set(name, 30);
    local.set(body, 30 + name.byteLength);
    const central = new Uint8Array(46 + name.byteLength);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, e.unixMode !== undefined ? (3 << 8) | 20 : 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.byteLength, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.byteLength, true);
    cv.setUint32(38, e.unixMode !== undefined ? (e.unixMode << 16) >>> 0 : 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.byteLength;
  }
  const cdSize = centrals.reduce((s, c) => s + c.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

export interface TarEntrySpec {
  name: string;
  data?: string | Uint8Array;
  type?: '0' | '1' | '2' | '5' | 'g' | 'x';
  linkname?: string;
}

function writeString(buf: Uint8Array, offset: number, length: number, value: string): void {
  buf.set(enc.encode(value).subarray(0, length), offset);
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number): void {
  writeString(buf, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`);
}

export function makeTar(entries: TarEntrySpec[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const e of entries) {
    const data = typeof e.data === 'string' ? enc.encode(e.data) : (e.data ?? new Uint8Array());
    const h = new Uint8Array(512);
    writeString(h, 0, 100, e.name);
    writeOctal(h, 100, 8, 0o644);
    writeOctal(h, 108, 8, 0);
    writeOctal(h, 116, 8, 0);
    writeOctal(h, 124, 12, data.byteLength);
    writeOctal(h, 136, 12, 0);
    h.fill(32, 148, 156);
    h[156] = (e.type ?? '0').charCodeAt(0);
    if (e.linkname) writeString(h, 157, 100, e.linkname);
    writeString(h, 257, 6, 'ustar\0');
    writeString(h, 263, 2, '00');
    let sum = 0;
    for (const b of h) sum += b;
    writeString(h, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
    chunks.push(h);
    const padded = new Uint8Array(Math.ceil(data.byteLength / 512) * 512);
    padded.set(data);
    chunks.push(padded);
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

export function makeTarGz(entries: TarEntrySpec[]): Uint8Array {
  return new Uint8Array(gzipSync(makeTar(entries)));
}

export function skillMd(
  name: string,
  description: string,
  body = '# Instructions\n\nDo the task carefully.\n',
  extra = '',
): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}`;
}
