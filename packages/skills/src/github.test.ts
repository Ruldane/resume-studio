import { describe, expect, it } from 'vitest';
import {
  type FetchLike,
  fetchGithubRepoSnapshot,
  parseGithubUrl,
  readTarGzSafely,
  readTarSafely,
} from './github';
import { discoverSkillsInTree } from './loaders';
import { makeTar, makeTarGz, skillMd } from './test-helpers';

const SHA = '74ae19e0123456789abcdef0123456789abcdef0'.slice(0, 40);

describe('tar reader', () => {
  it('reads files, strips the top folder and rejects links and traversal', () => {
    const tar = makeTar([
      { name: 'pax_global_header', type: 'g', data: '52 comment=74ae19e\n' },
      { name: 'owner-repo-74ae19e/', type: '5' },
      { name: 'owner-repo-74ae19e/skills/demo/SKILL.md', data: skillMd('demo', 'Demo') },
      { name: 'owner-repo-74ae19e/skills/demo/link', type: '2', linkname: '/etc/passwd' },
      { name: 'owner-repo-74ae19e/skills/demo/hard', type: '1', linkname: 'SKILL.md' },
      { name: 'owner-repo-74ae19e/../../evil.md', data: 'x' },
    ]);
    const r = readTarSafely(tar, { stripComponents: 1 });
    expect(r.files.map((f) => f.path)).toEqual(['skills/demo/SKILL.md']);
    expect(r.rejected.map((x) => x.reason)).toEqual([
      'symbolic links are not allowed',
      'hard links are not allowed',
      'path traversal (..)',
    ]);
  });

  it('supports pax long paths and enforces size limits', () => {
    const longPath = `root/${'d'.repeat(120)}/SKILL.md`;
    const tar = makeTar([
      {
        name: 'PaxHeader',
        type: 'x',
        data: `${(`path=${longPath}\n`.length + 4).toString()} path=${longPath}\n`,
      },
      { name: 'ignored-short-name', data: 'hello' },
    ]);
    expect(readTarSafely(tar).files[0]?.path).toBe(longPath);
    const big = makeTarGz([{ name: 'r/a.bin', data: new Uint8Array(3000).fill(1) }]);
    expect(readTarGzSafely(big, { maxEntryBytes: 1000 }).rejected[0]?.reason).toMatch(/exceeds 1000/);
    expect(() =>
      readTarGzSafely(
        makeTarGz([
          { name: 'r/a', data: 'aaaa' },
          { name: 'r/b', data: 'bbbb' },
        ]),
        { maxTotalBytes: 6, maxCompressedBytes: 1_000_000 },
      ),
    ).toThrow(/expands beyond/);
  });

  it('rejects a corrupted header checksum', () => {
    const tar = makeTar([{ name: 'a.txt', data: 'x' }]);
    tar[0] = 'b'.charCodeAt(0);
    expect(() => readTarSafely(tar)).toThrow(/checksum/);
  });
});

describe('parseGithubUrl', () => {
  it('parses repository and tree URLs and rejects others', () => {
    expect(parseGithubUrl('https://github.com/paramchoudhary/resumeskills')).toEqual({
      owner: 'paramchoudhary',
      repo: 'resumeskills',
    });
    expect(parseGithubUrl('https://github.com/o/r/tree/main/skills/x')).toEqual({
      owner: 'o',
      repo: 'r',
      ref: 'main',
      subdirectory: 'skills/x',
    });
    expect(parseGithubUrl('http://github.com/o/r')).toBeNull();
    expect(parseGithubUrl('https://evil.example/o/r')).toBeNull();
    expect(parseGithubUrl('https://user:pw@github.com/o/r')).toBeNull();
  });
});

describe('fetchGithubRepoSnapshot (injected fetch, no network)', () => {
  const tarball = makeTarGz([
    {
      name: `o-r-${SHA.slice(0, 7)}/LICENSE`,
      data: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy',
    },
    { name: `o-r-${SHA.slice(0, 7)}/skills/demo/SKILL.md`, data: skillMd('demo', 'Demo skill') },
    { name: `o-r-${SHA.slice(0, 7)}/.claude/skills/demo/SKILL.md`, data: skillMd('demo', 'Demo skill') },
  ]);

  function fakeFetch(log: Array<{ url: string; headers: Record<string, string> }>): FetchLike {
    return async (url, init) => {
      log.push({ url, headers: init?.headers ?? {} });
      const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });
      if (url === 'https://api.github.com/repos/o/r/commits/main') {
        return {
          status: 200,
          ok: true,
          headers: headers({}),
          text: async () => `${SHA}\n`,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url === `https://api.github.com/repos/o/r/tarball/${SHA}`) {
        return {
          status: 302,
          ok: false,
          headers: headers({ location: `https://codeload.github.com/o/r/legacy.tar.gz/${SHA}` }),
          text: async () => '',
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url === `https://codeload.github.com/o/r/legacy.tar.gz/${SHA}`) {
        const copy = tarball.slice();
        return {
          status: 200,
          ok: true,
          headers: headers({}),
          text: async () => '',
          arrayBuffer: async () => copy.buffer,
        };
      }
      return {
        status: 404,
        ok: false,
        headers: headers({}),
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };
  }

  it('resolves the ref to a commit SHA, follows only GitHub redirects and never forwards the token', async () => {
    const log: Array<{ url: string; headers: Record<string, string> }> = [];
    const snap = await fetchGithubRepoSnapshot({
      owner: 'o',
      repo: 'r',
      ref: 'main',
      token: 'ghp_secret',
      fetch: fakeFetch(log),
    });
    expect(snap.sha).toBe(SHA);
    expect(snap.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(snap.files.map((f) => f.path).sort()).toEqual([
      '.claude/skills/demo/SKILL.md',
      'LICENSE',
      'skills/demo/SKILL.md',
    ]);
    expect(log.find((l) => l.url.startsWith('https://codeload'))?.headers.Authorization).toBeUndefined();
    expect(JSON.stringify(snap)).not.toContain('ghp_secret');
    const discovered = discoverSkillsInTree(snap.files);
    expect(discovered.skills.map((s) => s.dir)).toEqual(['skills/demo']);
    expect(discovered.skills[0]?.aliases).toEqual(['.claude/skills/demo']);
    expect(discovered.packLicense?.spdx).toBe('MIT');
  });

  it('keeps the root license when importing a sub-directory and rejects foreign redirects', async () => {
    const snap = await fetchGithubRepoSnapshot({
      owner: 'o',
      repo: 'r',
      ref: SHA,
      subdirectory: 'skills',
      fetch: fakeFetch([]),
    });
    expect(snap.files.map((f) => f.path).sort()).toEqual(['LICENSE', 'demo/SKILL.md']);
    const evil: FetchLike = async () => ({
      status: 302,
      ok: false,
      headers: { get: (n: string) => (n === 'location' ? 'https://169.254.169.254/x' : null) },
      text: async () => '',
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    await expect(fetchGithubRepoSnapshot({ owner: 'o', repo: 'r', ref: SHA, fetch: evil })).rejects.toThrow(
      /Refusing to download/,
    );
    await expect(
      fetchGithubRepoSnapshot({ owner: '../x', repo: 'r', ref: 'main', fetch: evil }),
    ).rejects.toThrow(/Invalid GitHub/);
  });
});
