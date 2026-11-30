/**
 * Import preview (SPEC §9.2): for each discovered skill, shows manifest, license, files, scripts, requested
 * permissions, size, duplicates/conflicts, validation, audit findings and the resulting import status.
 * Nothing here enables a skill; the user selects skills or the pack and enables them explicitly later.
 */
import { type AuditFinding, auditSkill, decideImportStatus, type ImportStatus } from './audit';
import type { DiscoveredSkill, TreeDiscoveryResult } from './loaders';
import { totalSize } from './package';
import { type HostPermission, mapAllowedToolsToRequests } from './permissions';
import type { SkillManifest, ValidationResult } from './types';
import { validateSkill } from './validate';

export interface SkillImportPreview {
  name: string;
  dir: string;
  contentHash: string;
  manifest: SkillManifest;
  license: DiscoveredSkill['license'];
  files: Array<{ path: string; kind: string; size: number; sha256: string }>;
  scripts: string[];
  sizeBytes: number;
  requestedPermissions: HostPermission[];
  unmappedTools: string[];
  aliases: string[];
  validation: ValidationResult;
  findings: AuditFinding[];
  status: ImportStatus;
  /** Scripts are never runnable after import in this release. */
  scriptsEnabled: false;
}

export interface PackImportPreview {
  skills: SkillImportPreview[];
  aliases: TreeDiscoveryResult['aliases'];
  conflicts: TreeDiscoveryResult['conflicts'];
  rejected: TreeDiscoveryResult['rejected'];
  packLicense: TreeDiscoveryResult['packLicense'];
  counts: { discovered: number; quarantined: number; disabled: number };
}

export function previewSkill(skill: DiscoveredSkill): SkillImportPreview {
  const findings = auditSkill(skill.pkg, { license: skill.license.spdx });
  const tools = mapAllowedToolsToRequests(skill.pkg.manifest.allowedTools);
  return {
    name: skill.pkg.manifest.name || skill.pkg.dirName,
    dir: skill.dir,
    contentHash: skill.contentHash,
    manifest: skill.pkg.manifest,
    license: skill.license,
    files: skill.pkg.files.map((f) => ({ path: f.path, kind: f.kind, size: f.size, sha256: f.sha256 })),
    scripts: skill.pkg.files.filter((f) => f.kind === 'script').map((f) => f.path),
    sizeBytes: totalSize(skill.pkg),
    requestedPermissions: tools.requested,
    unmappedTools: tools.unmapped,
    aliases: skill.aliases,
    validation: validateSkill(skill.pkg),
    findings,
    status: decideImportStatus(findings, skill.license.spdx),
    scriptsEnabled: false,
  };
}

export function previewImport(discovery: TreeDiscoveryResult): PackImportPreview {
  const skills = discovery.skills.map(previewSkill);
  return {
    skills,
    aliases: discovery.aliases,
    conflicts: discovery.conflicts,
    rejected: discovery.rejected,
    packLicense: discovery.packLicense,
    counts: {
      discovered: skills.length,
      quarantined: skills.filter((s) => s.status === 'quarantined').length,
      disabled: skills.filter((s) => s.status === 'disabled').length,
    },
  };
}
