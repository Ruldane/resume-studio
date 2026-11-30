/** Shared types for the Agent Skills runtime (SPEC §9). */

export type SkillFileKind = 'skill_md' | 'reference' | 'script' | 'asset' | 'other';

export interface SkillFile {
  /** Safe POSIX path relative to the skill root. */
  path: string;
  /** Hex sha256 of the exact original bytes. */
  sha256: string;
  size: number;
  kind: SkillFileKind;
  /** UTF-8 text for small text-like files; absent for binary or oversized files. */
  text?: string;
}

/** Normalised view of the Agent Skills frontmatter. Validation is performed on `SkillPackage.frontmatter`. */
export interface SkillManifest {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  /** Parsed `allowed-tools` (space-delimited). A hint only, never authority. */
  allowedTools?: string[];
}

export interface SkillPackage {
  /** Directory name the skill was found in ('' when unknown, e.g. a single pasted SKILL.md). */
  dirName: string;
  manifest: SkillManifest;
  /** Raw parsed YAML frontmatter, kept for validation and round-trip export. */
  frontmatter: Record<string, unknown>;
  /** Markdown body of SKILL.md (the instructions). */
  instructions: string;
  files: SkillFile[];
  /** Errors produced while parsing SKILL.md (empty when it parsed). */
  parseErrors: string[];
  /** Host-specific configuration from `studio.skill.json`, kept outside the portable SKILL.md. */
  hostConfig?: Record<string, unknown>;
}

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface TreeFile {
  path: string;
  data: Uint8Array;
}
