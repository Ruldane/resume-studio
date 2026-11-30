import { safeRelativePath } from '@resume-studio/security';
import { totalSize } from './package';
import type { SkillPackage, ValidationIssue, ValidationResult } from './types';

/** Agent Skills spec: 1–64 chars, lowercase a-z/0-9 and hyphens, no leading/trailing/consecutive hyphens. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const KNOWN_FRONTMATTER_KEYS = [
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
] as const;

export interface SkillLimits {
  maxNameLength: number;
  maxDescriptionLength: number;
  maxCompatibilityLength: number;
  /** Cap on SKILL.md body (instructions) in bytes. */
  maxInstructionBytes: number;
  /** Recommended maximum SKILL.md lines (spec: keep under 500 lines) – warning only. */
  recommendedMaxLines: number;
  maxFiles: number;
  maxPackageBytes: number;
}

export const DEFAULT_SKILL_LIMITS: Readonly<SkillLimits> = Object.freeze({
  maxNameLength: 64,
  maxDescriptionLength: 1024,
  maxCompatibilityLength: 500,
  maxInstructionBytes: 64 * 1024,
  recommendedMaxLines: 500,
  maxFiles: 200,
  maxPackageBytes: 10 * 1024 * 1024,
});

export function validateSkill(pkg: SkillPackage, limits: Partial<SkillLimits> = {}): ValidationResult {
  const lim = { ...DEFAULT_SKILL_LIMITS, ...limits };
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) =>
    errors.push(path ? { code, message, path } : { code, message });
  const warn = (code: string, message: string, path?: string) =>
    warnings.push(path ? { code, message, path } : { code, message });

  for (const message of pkg.parseErrors) err('parse', message, 'SKILL.md');
  const fm = pkg.frontmatter;
  const hasFrontmatter = pkg.parseErrors.every((m) => !/frontmatter|SKILL\.md/i.test(m));

  if (hasFrontmatter) {
    const name = fm.name;
    if (typeof name !== 'string' || name.length === 0)
      err('name.missing', 'Frontmatter field "name" is required.');
    else {
      if (name.length > lim.maxNameLength)
        err('name.length', `"name" must be at most ${lim.maxNameLength} characters.`);
      if (!SKILL_NAME_PATTERN.test(name)) {
        err(
          'name.format',
          '"name" may only contain lowercase letters, digits and single hyphens, and must not start or end with a hyphen.',
        );
      }
      if (pkg.dirName === '')
        warn(
          'name.directory_unknown',
          'The skill directory is unknown; "name" will be used as the directory name.',
        );
      else if (pkg.dirName !== name)
        err('name.directory_mismatch', `"name" (${name}) must match the directory name (${pkg.dirName}).`);
    }

    const description = fm.description;
    if (typeof description !== 'string' || description.trim().length === 0) {
      err('description.missing', 'Frontmatter field "description" is required and must be non-empty.');
    } else if (description.length > lim.maxDescriptionLength) {
      err('description.length', `"description" must be at most ${lim.maxDescriptionLength} characters.`);
    }

    if ('license' in fm && typeof fm.license !== 'string') err('license.type', '"license" must be a string.');

    if ('compatibility' in fm) {
      if (typeof fm.compatibility !== 'string' || fm.compatibility.length === 0) {
        err('compatibility.type', '"compatibility" must be a non-empty string.');
      } else if (fm.compatibility.length > lim.maxCompatibilityLength) {
        err(
          'compatibility.length',
          `"compatibility" must be at most ${lim.maxCompatibilityLength} characters.`,
        );
      }
    }

    if ('metadata' in fm) {
      const md = fm.metadata;
      if (md === null || typeof md !== 'object' || Array.isArray(md))
        err('metadata.type', '"metadata" must be a mapping of string keys to string values.');
      else {
        for (const [key, value] of Object.entries(md as Record<string, unknown>)) {
          if (typeof value !== 'string')
            err('metadata.value', `metadata.${key} must be a string (quote numbers such as "1.0").`);
        }
      }
    }

    if ('allowed-tools' in fm) {
      const tools = fm['allowed-tools'];
      if (Array.isArray(tools))
        warn(
          'allowed_tools.format',
          '"allowed-tools" should be a space-separated string; a list was accepted as a hint.',
        );
      else if (typeof tools !== 'string')
        err('allowed_tools.type', '"allowed-tools" must be a space-separated string.');
      warn(
        'allowed_tools.hint',
        '"allowed-tools" is treated as a request only; permissions are granted by the host.',
      );
    }

    for (const key of Object.keys(fm)) {
      if (!(KNOWN_FRONTMATTER_KEYS as readonly string[]).includes(key)) {
        warn('frontmatter.unknown_key', `Unknown frontmatter key "${key}" is preserved but ignored.`);
      }
    }
  }

  const instructionBytes = new TextEncoder().encode(pkg.instructions).byteLength;
  if (instructionBytes > lim.maxInstructionBytes) {
    err(
      'instructions.size',
      `SKILL.md instructions are ${instructionBytes} bytes; the limit is ${lim.maxInstructionBytes}.`,
    );
  }
  if (pkg.instructions.trim().length === 0 && pkg.parseErrors.length === 0) {
    warn('instructions.empty', 'SKILL.md has no instructions after the frontmatter.');
  }
  const lines = pkg.instructions.split('\n').length;
  if (lines > lim.recommendedMaxLines) {
    warn(
      'instructions.lines',
      `SKILL.md body has ${lines} lines; the specification recommends under ${lim.recommendedMaxLines}.`,
    );
  }

  if (pkg.files.length > lim.maxFiles)
    err('package.files', `Package has ${pkg.files.length} files; the limit is ${lim.maxFiles}.`);
  const size = totalSize(pkg);
  if (size > lim.maxPackageBytes)
    err('package.size', `Package is ${size} bytes; the limit is ${lim.maxPackageBytes}.`);
  for (const file of pkg.files) {
    const safe = safeRelativePath(file.path);
    if (!safe.ok || safe.path !== file.path)
      err('file.path', `Unsafe file path: ${safe.ok ? 'not normalised' : safe.reason}.`, file.path);
  }
  for (const ref of referencedPaths(pkg.instructions)) {
    const safe = safeRelativePath(ref);
    if (!safe.ok)
      warn(
        'reference.unsafe',
        `Instructions reference an unsafe path (${safe.reason}); it will not be loaded.`,
        ref,
      );
    else if (!pkg.files.some((f) => f.path === safe.path))
      warn('reference.missing', 'Instructions reference a file that is not in the package.', ref);
  }

  return { valid: errors.length === 0, errors, warnings };
}

/** Relative file references in Markdown links that point into references/, scripts/ or assets/. */
export function referencedPaths(markdown: string): string[] {
  const out = new Set<string>();
  for (const m of markdown.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
    const target = m[1] ?? '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    if (/^(\.\/)?(references|scripts|assets)\//.test(target) || target.includes('..'))
      out.add(target.replace(/^\.\//, ''));
  }
  return [...out];
}
