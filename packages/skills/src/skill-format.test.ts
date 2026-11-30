import { describe, expect, it } from 'vitest';
import { buildSkillPackage, classifySkillFile, contentHash } from './package';
import { parseSkillMd } from './parse';
import { skillMd } from './test-helpers';
import { validateSkill } from './validate';

const enc = new TextEncoder();
const pkgFrom = (dir: string, files: Record<string, string>) =>
  buildSkillPackage(
    dir,
    Object.entries(files).map(([path, text]) => ({ path, data: enc.encode(text) })),
  );

describe('parseSkillMd', () => {
  it('splits frontmatter and body (CRLF and BOM tolerant)', () => {
    const r = parseSkillMd('\ufeff---\r\nname: demo\r\ndescription: Demo\r\n---\r\n\r\n# Body\r\n');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.frontmatter).toEqual({ name: 'demo', description: 'Demo' });
      expect(r.body).toBe('\n# Body\n');
    }
  });

  it.each([
    ['# no frontmatter', /must start with a YAML frontmatter/],
    ['---\nname: x\n', /not closed/],
    ['---\n- a\n- b\n---\n', /must be a YAML mapping/],
    ['---\nname: a\nname: b\n---\n', /Invalid YAML/],
    ['---\nbase: &a [1]\nref: *a\n---\n', /Invalid YAML|alias/i],
    [`---\ndescription: ${'x'.repeat(17 * 1024)}\n---\n`, /exceeds 16384 bytes/],
  ])('rejects malformed frontmatter %#', (text, error) => {
    const r = parseSkillMd(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(error);
  });
});

describe('validateSkill', () => {
  it('accepts a spec-conformant skill with optional fields', () => {
    const pkg = pkgFrom('pdf-processing', {
      'SKILL.md': skillMd(
        'pdf-processing',
        'Extract PDF text. Use when handling PDFs.',
        'See [guide](references/REFERENCE.md).\n',
        'license: Apache-2.0\ncompatibility: Requires nothing\nmetadata:\n  author: example\n  version: "1.0"\nallowed-tools: Read WebFetch\n',
      ),
      'references/REFERENCE.md': '# Ref\n',
    });
    const v = validateSkill(pkg);
    expect(v.errors).toEqual([]);
    expect(v.valid).toBe(true);
    expect(pkg.manifest).toEqual({
      name: 'pdf-processing',
      description: 'Extract PDF text. Use when handling PDFs.',
      license: 'Apache-2.0',
      compatibility: 'Requires nothing',
      metadata: { author: 'example', version: '1.0' },
      allowedTools: ['Read', 'WebFetch'],
    });
    expect(v.warnings.map((w) => w.code)).toContain('allowed_tools.hint');
  });

  it.each([
    ['PDF-Processing', 'name.format'],
    ['-pdf', 'name.format'],
    ['pdf--processing', 'name.format'],
    ['a'.repeat(65), 'name.length'],
  ])('rejects invalid name %s', (name, code) => {
    const pkg = pkgFrom(name, { 'SKILL.md': skillMd(name, 'Valid description') });
    expect(validateSkill(pkg).errors.map((e) => e.code)).toContain(code);
  });

  it('requires name to match the directory and description to be within limits', () => {
    const mismatch = pkgFrom('other-dir', { 'SKILL.md': skillMd('demo', 'x') });
    expect(validateSkill(mismatch).errors.map((e) => e.code)).toEqual(['name.directory_mismatch']);
    const longDesc = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'd'.repeat(1025)) });
    expect(validateSkill(longDesc).errors.map((e) => e.code)).toEqual(['description.length']);
    const missing = pkgFrom('demo', { 'SKILL.md': '---\nname: demo\n---\nbody' });
    expect(validateSkill(missing).errors.map((e) => e.code)).toEqual(['description.missing']);
  });

  it('checks compatibility length, metadata string map and unknown keys', () => {
    const pkg = pkgFrom('demo', {
      'SKILL.md': skillMd(
        'demo',
        'Demo',
        'body',
        `compatibility: ${'c'.repeat(501)}\nmetadata:\n  version: 1.0\nvendor-flag: true\n`,
      ),
    });
    const v = validateSkill(pkg);
    expect(v.errors.map((e) => e.code).sort()).toEqual(['compatibility.length', 'metadata.value']);
    expect(v.warnings.map((w) => w.code)).toContain('frontmatter.unknown_key');
  });

  it('caps instruction size and total package size', () => {
    const big = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'Demo', 'x'.repeat(70 * 1024)) });
    expect(validateSkill(big).errors.map((e) => e.code)).toContain('instructions.size');
    const pkg = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'Demo'), 'assets/a.txt': 'y'.repeat(2000) });
    expect(validateSkill(pkg, { maxPackageBytes: 1000 }).errors.map((e) => e.code)).toContain('package.size');
  });

  it('reports a missing SKILL.md and missing referenced files', () => {
    expect(validateSkill(pkgFrom('demo', { 'README.md': 'x' })).errors[0]?.message).toBe(
      'SKILL.md is missing',
    );
    const pkg = pkgFrom('demo', {
      'SKILL.md': skillMd('demo', 'Demo', 'Read [x](references/missing.md) and [y](../../etc/passwd).'),
    });
    const codes = validateSkill(pkg).warnings.map((w) => w.code);
    expect(codes).toContain('reference.missing');
    expect(codes).toContain('reference.unsafe');
  });
});

describe('package model', () => {
  it('classifies files by role and executable content', () => {
    const b = (s: string) => enc.encode(s);
    expect(classifySkillFile('SKILL.md', b(''))).toBe('skill_md');
    expect(classifySkillFile('references/a.md', b(''))).toBe('reference');
    expect(classifySkillFile('scripts/run.txt', b(''))).toBe('script');
    expect(classifySkillFile('assets/logo.png', b(''))).toBe('asset');
    expect(classifySkillFile('assets/tool.py', b(''))).toBe('script');
    expect(classifySkillFile('notes/run', b('#!/bin/sh\necho hi'))).toBe('script');
    expect(classifySkillFile('notes/readme.md', b('# x'))).toBe('other');
  });

  it('content hash is stable regardless of file order and changes with content', () => {
    const a = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'Demo'), 'references/a.md': 'A' });
    const b = buildSkillPackage('demo', [
      { path: 'references/a.md', data: enc.encode('A') },
      { path: 'SKILL.md', data: enc.encode(skillMd('demo', 'Demo')) },
    ]);
    const c = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'Demo'), 'references/a.md': 'B' });
    expect(contentHash(a)).toBe(contentHash(b));
    expect(contentHash(a)).not.toBe(contentHash(c));
  });

  it('reads host config from studio.skill.json outside the portable SKILL.md', () => {
    const pkg = pkgFrom('demo', {
      'SKILL.md': skillMd('demo', 'Demo'),
      'studio.skill.json': '{"id":"demo","mandatory":true}',
    });
    expect(pkg.hostConfig).toEqual({ id: 'demo', mandatory: true });
    const broken = pkgFrom('demo', { 'SKILL.md': skillMd('demo', 'Demo'), 'studio.skill.json': '{' });
    expect(broken.parseErrors).toContain('studio.skill.json is not valid JSON');
  });
});
