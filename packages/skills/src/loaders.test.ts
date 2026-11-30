import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverSkillsInTree,
  loadBuiltinSkills,
  loadSkillFromDirectory,
  loadSkillFromMarkdown,
} from './loaders';
import { skillMd } from './test-helpers';
import type { TreeFile } from './types';
import { validateSkill } from './validate';

const enc = new TextEncoder();
const tree = (files: Record<string, string>): TreeFile[] =>
  Object.entries(files).map(([path, t]) => ({ path, data: enc.encode(t) }));

describe('discoverSkillsInTree', () => {
  it('deduplicates vendor mirrors and identical copies, preferring the canonical skills/ copy', () => {
    const md = skillMd('resume-tailor', 'Tailor a resume');
    const result = discoverSkillsInTree(
      tree({
        LICENSE:
          'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy',
        'skills/resume-tailor/SKILL.md': md,
        '.claude/skills/resume-tailor/SKILL.md': md,
        '.agents/skills/resume-tailor/SKILL.md': md,
        '.cursor/skills/resume-tailor/SKILL.md': skillMd('resume-tailor', 'Tailor a resume (older mirror)'),
        'skills/cover-letter/SKILL.md': skillMd('cover-letter', 'Write letters'),
        'skills/cover-letter/references/tone.md': '# Tone',
        'examples/cover-letter/SKILL.md': skillMd('cover-letter', 'Write letters'),
        'examples/cover-letter/references/tone.md': '# Tone',
      }),
    );
    expect(result.skills.map((s) => s.dir)).toEqual(['skills/cover-letter', 'skills/resume-tailor']);
    const tailor = result.skills.find((s) => s.dir === 'skills/resume-tailor');
    expect(tailor?.aliases).toEqual([
      '.agents/skills/resume-tailor',
      '.claude/skills/resume-tailor',
      '.cursor/skills/resume-tailor',
    ]);
    expect(result.aliases.filter((a) => a.reason === 'vendor_mirror').map((a) => a.path)).toEqual([
      '.cursor/skills/resume-tailor',
    ]);
    expect(result.conflicts.map((c) => c.name)).toEqual(['resume-tailor']);
    expect(result.aliases).toContainEqual({
      path: 'examples/cover-letter',
      canonical: 'skills/cover-letter',
      reason: 'identical_content',
    });
    expect(result.skills.find((s) => s.dir === 'skills/cover-letter')?.pkg.files.map((f) => f.path)).toEqual([
      'SKILL.md',
      'references/tone.md',
    ]);
    expect(result.packLicense?.spdx).toBe('MIT');
    expect(tailor?.license.source).toBe('pack_file');
  });

  it('reports conflicts between different non-vendor skills with the same name', () => {
    const result = discoverSkillsInTree(
      tree({ 'a/demo/SKILL.md': skillMd('demo', 'One'), 'b/demo/SKILL.md': skillMd('demo', 'Two') }),
    );
    expect(result.skills).toHaveLength(2);
    expect(result.conflicts[0]?.message).toMatch(/Multiple different skills/);
  });

  it('gives nested skills their own files and rejects unsafe tree paths', () => {
    const result = discoverSkillsInTree(
      tree({
        'pack/SKILL.md': skillMd('pack', 'Parent'),
        'pack/references/p.md': 'p',
        'pack/child/SKILL.md': skillMd('child', 'Child'),
        'pack/child/references/c.md': 'c',
        '../escape/SKILL.md': skillMd('escape', 'x'),
      }),
    );
    const parent = result.skills.find((s) => s.dir === 'pack');
    const child = result.skills.find((s) => s.dir === 'pack/child');
    expect(parent?.pkg.files.map((f) => f.path)).toEqual(['SKILL.md', 'references/p.md']);
    expect(child?.pkg.files.map((f) => f.path)).toEqual(['SKILL.md', 'references/c.md']);
    expect(result.rejected[0]?.reason).toBe('path traversal (..)');
  });

  it('uses a frontmatter license when recognised and otherwise leaves it unknown', () => {
    const result = discoverSkillsInTree(
      tree({
        'x/SKILL.md': skillMd('x', 'X', 'b', 'license: Apache-2.0\n'),
        'y/SKILL.md': skillMd('y', 'Y', 'b', 'license: Custom terms\n'),
      }),
    );
    expect(result.skills.map((s) => s.license.spdx)).toEqual(['Apache-2.0', null]);
  });
});

describe('loadSkillFromDirectory', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('loads a skill directory, rejects symlinks/junctions and keeps paths inside the root', async () => {
    dir = mkdtempSync(join(tmpdir(), 'skill-'));
    const root = join(dir, 'demo-skill');
    mkdirSync(join(root, 'references'), { recursive: true });
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(dir, 'outside', 'secret.txt'), 'secret');
    writeFileSync(join(root, 'SKILL.md'), skillMd('demo-skill', 'Demo'));
    writeFileSync(join(root, 'references', 'a.md'), '# A');
    let linked = false;
    try {
      symlinkSync(join(dir, 'outside'), join(root, 'escape'), 'junction');
      linked = true;
    } catch {
      linked = false;
    }
    const loaded = await loadSkillFromDirectory(root);
    expect(loaded.pkg.files.map((f) => f.path)).toEqual(['SKILL.md', 'references/a.md']);
    expect(validateSkill(loaded.pkg).valid).toBe(true);
    if (linked)
      expect(loaded.rejected).toEqual([{ path: 'escape', reason: 'symbolic links are not allowed' }]);
  });
});

describe('loadSkillFromMarkdown', () => {
  it('uses the frontmatter name as directory name unless a hint is given', () => {
    const a = loadSkillFromMarkdown(skillMd('pasted-skill', 'Pasted'));
    expect(a.pkg.dirName).toBe('pasted-skill');
    expect(validateSkill(a.pkg).valid).toBe(true);
    const b = loadSkillFromMarkdown(skillMd('pasted-skill', 'Pasted'), 'other');
    expect(validateSkill(b.pkg).errors.map((e) => e.code)).toEqual(['name.directory_mismatch']);
  });
});

describe('built-in skill library', () => {
  it('loads every built-in skill directory with SKILL.md and host config', async () => {
    const pack = await loadBuiltinSkills();
    expect(pack.rejected).toEqual([]);
    expect(pack.skills.length).toBeGreaterThan(0);
    for (const s of pack.skills) {
      expect(s.pkg.files.some((f) => f.path === 'SKILL.md')).toBe(true);
      expect(s.pkg.files.every((f) => f.kind !== 'script')).toBe(true);
    }
    const auditor = pack.skills.find((s) => s.pkg.dirName === 'resume-completeness-auditor');
    expect(auditor && validateSkill(auditor.pkg).errors).toEqual([]);
  });
});
