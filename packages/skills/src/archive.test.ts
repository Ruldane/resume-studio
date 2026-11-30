import { ArchiveError, readZipSafely, safeRelativePath } from '@resume-studio/security';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { loadSkillsFromZip } from './loaders';
import { makeZip, skillMd } from './test-helpers';

describe('safeRelativePath', () => {
  it.each([
    ['skills/a/SKILL.md', 'skills/a/SKILL.md'],
    ['./skills//a/./SKILL.md', 'skills/a/SKILL.md'],
    ['dir/', 'dir'],
  ])('normalises %s', (input, expected) => {
    const r = safeRelativePath(input);
    expect(r.ok && r.path).toBe(expected);
  });

  it.each([
    ['', 'empty path'],
    ['/etc/passwd', 'absolute path'],
    ['../evil', 'path traversal (..)'],
    ['a/../../evil', 'path traversal (..)'],
    ['C:/Windows/x', 'drive letter in path'],
    ['C:evil', 'drive letter in path'],
    ['a\\..\\evil', 'backslash in path'],
    ['\\\\server\\share', 'backslash in path'],
    ['a/b\u0000c', 'control character in path'],
    ['a/CON', 'reserved device name in path'],
    ['a/file.txt:stream', 'colon in path segment'],
    ['a/trailing.', 'path segment ends with dot or space'],
    ['~/x', 'home-relative path'],
    ['a/\u202Egnp.exe', 'invisible or bidirectional character in path'],
  ])('rejects %j', (input, reason) => {
    const r = safeRelativePath(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });
});

describe('readZipSafely', () => {
  it('reads a JSZip-generated archive and skips directory entries', async () => {
    const zip = new JSZip();
    zip.file('pack/skills/demo/SKILL.md', skillMd('demo', 'Demo skill'));
    zip.file('pack/skills/demo/references/guide.md', '# Guide\n');
    zip.folder('pack/empty');
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const result = readZipSafely(bytes);
    expect(result.rejected).toEqual([]);
    expect(result.files.map((f) => f.path).sort()).toEqual([
      'pack/skills/demo/SKILL.md',
      'pack/skills/demo/references/guide.md',
    ]);
    expect(new TextDecoder().decode(result.files.find((f) => f.path.endsWith('guide.md'))?.data)).toBe(
      '# Guide\n',
    );
  });

  it('rejects traversal, absolute, drive-letter and backslash entries but keeps safe ones', () => {
    const bytes = makeZip([
      { name: 'ok.txt', data: 'fine' },
      { name: '../evil.txt', data: 'x' },
      { name: '/abs.txt', data: 'x' },
      { name: 'C:/win.txt', data: 'x' },
      { name: 'a\\..\\..\\b.txt', data: 'x' },
    ]);
    const result = readZipSafely(bytes);
    expect(result.files.map((f) => f.path)).toEqual(['ok.txt']);
    expect(result.rejected.map((r) => r.reason)).toEqual([
      'path traversal (..)',
      'absolute path',
      'drive letter in path',
      'backslash in path',
    ]);
  });

  it('rejects symlink entries from UNIX mode bits', async () => {
    const bytes = makeZip([
      { name: 'skill/SKILL.md', data: 'x', unixMode: 0o100644 },
      { name: 'skill/link', data: '/etc/passwd', unixMode: 0o120777 },
    ]);
    const result = readZipSafely(bytes);
    expect(result.files.map((f) => f.path)).toEqual(['skill/SKILL.md']);
    expect(result.rejected).toEqual([
      { path: 'skill/link', reason: 'symbolic link entries are not allowed' },
    ]);

    // Same check against a real JSZip archive with UNIX permissions.
    const zip = new JSZip();
    zip.file('a.txt', 'a', { unixPermissions: 0o100644 });
    zip.file('b', 'a.txt', { unixPermissions: 0o120777 });
    const real = await zip.generateAsync({ type: 'uint8array', platform: 'UNIX' });
    expect(readZipSafely(real).rejected.map((r) => r.path)).toEqual(['b']);
  });

  it('rejects duplicate paths after normalisation (case and ./ variants)', () => {
    const result = readZipSafely(
      makeZip([
        { name: 'a/SKILL.md', data: '1' },
        { name: './a/SKILL.md', data: '2' },
        { name: 'A/skill.md', data: '3' },
      ]),
    );
    expect(result.files).toHaveLength(1);
    expect(result.rejected.every((r) => r.reason === 'duplicate path after normalisation')).toBe(true);
    expect(result.rejected).toHaveLength(2);
  });

  it('rejects a high-ratio entry (zip bomb) without inflating it', () => {
    const zeros = new Uint8Array(4 * 1024 * 1024);
    const result = readZipSafely(
      makeZip([
        { name: 'bomb.bin', data: zeros, method: 'deflate' },
        { name: 'ok.md', data: 'ok' },
      ]),
    );
    expect(result.files.map((f) => f.path)).toEqual(['ok.md']);
    expect(result.rejected[0]?.reason).toMatch(/compression ratio/);
  });

  it('caps inflation when the header under-declares the size', () => {
    const big = new Uint8Array(64 * 1024).fill(65);
    const result = readZipSafely(
      makeZip([{ name: 'liar.txt', data: big, method: 'deflate', declaredSize: 100 }]),
    );
    expect(result.files).toEqual([]);
    expect(result.rejected[0]?.reason).toMatch(/decompression failed|size/);
  });

  it('rejects entries over the per-entry limit and throws on total/entry-count limits', () => {
    const data = new Uint8Array(2000).map((_, i) => (i * 7919) % 251);
    expect(
      readZipSafely(makeZip([{ name: 'x.bin', data }]), { maxEntryBytes: 1000 }).rejected[0]?.reason,
    ).toMatch(/exceeds 1000/);
    expect(() =>
      readZipSafely(
        makeZip([
          { name: 'a', data },
          { name: 'b', data },
        ]),
        { maxTotalBytes: 3000 },
      ),
    ).toThrow(ArchiveError);
    expect(() =>
      readZipSafely(makeZip([{ name: 'a' }, { name: 'b' }, { name: 'c' }]), { maxEntries: 2 }),
    ).toThrow(/entries/);
  });

  it('throws on non-zip input and detects CRC corruption', () => {
    expect(() => readZipSafely(new TextEncoder().encode('not a zip file at all, definitely not'))).toThrow(
      ArchiveError,
    );
    const bytes = makeZip([{ name: 'a.txt', data: 'hello world' }]);
    bytes[30 + 'a.txt'.length] = 'H'.charCodeAt(0); // corrupt stored data
    expect(readZipSafely(bytes).rejected[0]?.reason).toBe('CRC mismatch');
  });

  it('loadSkillsFromZip discovers skills and carries archive rejections', () => {
    const bytes = makeZip([
      { name: 'repo/skills/good/SKILL.md', data: skillMd('good', 'A good skill') },
      { name: 'repo/skills/good/../../../escape.md', data: 'x' },
    ]);
    const result = loadSkillsFromZip(bytes);
    expect(result.skills.map((s) => s.pkg.manifest.name)).toEqual(['good']);
    expect(result.rejected).toEqual([
      { path: 'repo/skills/good/../../../escape.md', reason: 'path traversal (..)' },
    ]);
  });
});
