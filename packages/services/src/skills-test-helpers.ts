/** Test-only helpers: build stored ZIP and tar.gz archives in memory (no network, no files). */
import { crc32, gzipSync } from 'node:zlib';

const enc = new TextEncoder();

export function makeZip(entries: Array<{ name: string; data: string }>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const raw = enc.encode(e.data);
    const crc = crc32(raw) >>> 0;
    const local = new Uint8Array(30 + name.byteLength + raw.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, raw.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
    lv.setUint16(26, name.byteLength, true);
    local.set(name, 30);
    local.set(raw, 30 + name.byteLength);
    const central = new Uint8Array(46 + name.byteLength);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, raw.byteLength, true);
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, name.byteLength, true);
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

function putString(buf: Uint8Array, offset: number, length: number, value: string) {
  buf.set(enc.encode(value).subarray(0, length), offset);
}
function putOctal(buf: Uint8Array, offset: number, length: number, value: number) {
  putString(buf, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`);
}

export function makeTarGz(entries: Array<{ name: string; data: string }>): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const e of entries) {
    const data = enc.encode(e.data);
    const h = new Uint8Array(512);
    putString(h, 0, 100, e.name);
    putOctal(h, 100, 8, 0o644);
    putOctal(h, 108, 8, 0);
    putOctal(h, 116, 8, 0);
    putOctal(h, 124, 12, data.byteLength);
    putOctal(h, 136, 12, 0);
    h.fill(32, 148, 156);
    h[156] = '0'.charCodeAt(0);
    putString(h, 257, 6, 'ustar\0');
    putString(h, 263, 2, '00');
    let sum = 0;
    for (const b of h) sum += b;
    putString(h, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
    chunks.push(h);
    const padded = new Uint8Array(Math.ceil(data.byteLength / 512) * 512);
    padded.set(data);
    chunks.push(padded);
  }
  chunks.push(new Uint8Array(1024));
  const tar = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
  let p = 0;
  for (const c of chunks) {
    tar.set(c, p);
    p += c.byteLength;
  }
  return new Uint8Array(gzipSync(tar));
}

export function skillMarkdown(
  name: string,
  description: string,
  body: string,
  extraFrontmatter = '',
): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extraFrontmatter}---\n\n${body}\n`;
}
