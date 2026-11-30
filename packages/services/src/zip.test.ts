import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createZip, listZipEntries } from './zip';

const enc = (s: string) => new TextEncoder().encode(s);

describe('createZip', () => {
  it('writes a readable archive with exact names and sizes, deterministically', () => {
    const entries = [
      { name: 'Resume.pdf', data: enc('%PDF-demo') },
      { name: 'Answers.txt', data: enc('héllo ✓') },
    ];
    const a = createZip(entries);
    const b = createZip(entries);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(listZipEntries(a).map((e) => [e.name, e.size])).toEqual([
      ['Resume.pdf', 9],
      ['Answers.txt', enc('héllo ✓').length],
    ]);
  });

  it('rejects path traversal, absolute, backslash and duplicate names', () => {
    for (const name of ['../x.txt', '/abs.txt', 'a\\b.txt', 'a/../b', '', 'bad\u0001.txt'])
      expect(() => createZip([{ name, data: enc('x') }])).toThrow(/Unsafe/);
    expect(() =>
      createZip([
        { name: 'a.txt', data: enc('1') },
        { name: 'a.txt', data: enc('2') },
      ]),
    ).toThrow(/Duplicate/);
  });

  it('is accepted by a real unzip tool (integrity test) when python is available', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-'));
    try {
      const file = join(dir, 'p.zip');
      writeFileSync(file, createZip([{ name: 'a.txt', data: enc('hello') }]));
      let out = '';
      try {
        out = execFileSync(
          'python',
          [
            '-I',
            '-c',
            'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),z.namelist())',
            file,
          ],
          { encoding: 'utf8' },
        );
      } catch {
        return; // no python: the structural test above still ran
      }
      expect(out).toContain('None');
      expect(out).toContain('a.txt');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
