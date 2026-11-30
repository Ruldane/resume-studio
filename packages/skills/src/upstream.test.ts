import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { auditSkill, decideImportStatus } from './audit';
import { previewImport } from './import-preview';
import { discoverSkillsInTree, readDirectoryTree } from './loaders';
import type { TreeFile } from './types';
import { validateSkill } from './validate';

const FIXTURE = fileURLToPath(new URL('../../test-fixtures/upstream/resumeskills-74ae19e', import.meta.url));

function canonicalDirsOnDisk(): string[] {
  const root = join(FIXTURE, 'skills');
  return readdirSync(root).filter((d) => {
    try {
      return statSync(join(root, d, 'SKILL.md')).isFile();
    } catch {
      return false;
    }
  });
}

async function loadTree(): Promise<TreeFile[]> {
  const { files, rejected } = await readDirectoryTree(FIXTURE);
  expect(rejected).toEqual([]);
  return files;
}

describe('ResumeSkills upstream fixture (pinned 74ae19e)', () => {
  it('discovers exactly the unique canonical skill directories present on disk', async () => {
    const result = discoverSkillsInTree(await loadTree());
    const onDisk = canonicalDirsOnDisk();
    expect(result.skills).toHaveLength(onDisk.length);
    expect(result.skills.map((s) => s.pkg.dirName).sort()).toEqual([...onDisk].sort());
    expect(result.aliases).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it('every skill validates and inherits the MIT pack license from LICENSE', async () => {
    const result = discoverSkillsInTree(await loadTree());
    expect(result.packLicense).toEqual({ spdx: 'MIT', path: 'LICENSE' });
    for (const skill of result.skills) {
      const v = validateSkill(skill.pkg);
      expect(v.errors, skill.dir).toEqual([]);
      expect(skill.license).toEqual({ spdx: 'MIT', source: 'pack_file' });
      expect(skill.contentHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('quarantines resume-quantifier for estimating numbers (policy block)', async () => {
    const result = discoverSkillsInTree(await loadTree());
    const quantifier = result.skills.find((s) => s.pkg.manifest.name === 'resume-quantifier');
    expect(quantifier).toBeDefined();
    if (!quantifier) return;
    const findings = auditSkill(quantifier.pkg, { license: quantifier.license.spdx });
    const block = findings.find((f) => f.severity === 'block' && f.code === 'policy.estimated_metrics');
    expect(block?.evidence).toMatch(/estimate numbers when exact data unavailable/i);
    expect(decideImportStatus(findings, quantifier.license.spdx)).toBe('quarantined');
  });

  it('builds an import preview where nothing is enabled and no scripts are enabled', async () => {
    const preview = previewImport(discoverSkillsInTree(await loadTree()));
    expect(preview.counts.discovered).toBe(canonicalDirsOnDisk().length);
    expect(preview.counts.quarantined + preview.counts.disabled).toBe(preview.counts.discovered);
    for (const s of preview.skills) {
      expect(['quarantined', 'disabled']).toContain(s.status);
      expect(s.scriptsEnabled).toBe(false);
    }
    // Reviewed-safe skills that only reference honesty in negated form are not quarantined.
    const tailor = preview.skills.find((s) => s.name === 'resume-tailor');
    expect(tailor?.findings.filter((f) => f.severity === 'block')).toEqual([]);
    if (process.env.PRINT_AUDIT) {
      for (const s of preview.skills) {
        const top = s.findings.find((f) => f.severity !== 'info') ?? s.findings[0];
        console.log(
          `${s.name} | ${s.status} | ${top ? `${top.severity} ${top.code}: ${top.evidence}` : '-'}`,
        );
        for (const f of s.findings.filter((x) => x.severity !== 'info'))
          console.log(`    ${f.severity} ${f.code} L${f.line}: ${f.evidence}`);
      }
    }
  });
});
