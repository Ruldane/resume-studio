import { createHash } from 'node:crypto';
import { parseSkillMd } from './parse';
import type { SkillFile, SkillFileKind, SkillManifest, SkillPackage, TreeFile } from './types';

const TEXT_EXTENSIONS =
  /\.(md|markdown|txt|json|ya?ml|csv|tsv|toml|xml|html?|css|svg|sh|bash|zsh|py|js|mjs|cjs|ts|ps1|bat|cmd|rb|pl|tex|rst|ini|cfg)$/i;
const SCRIPT_EXTENSIONS =
  /\.(sh|bash|zsh|fish|py|pyw|js|mjs|cjs|ts|ps1|psm1|bat|cmd|vbs|rb|pl|php|lua|exe|dll|so|dylib|jar|bin|com|scr|msi|app)$/i;
export const MAX_TEXT_FILE_BYTES = 256 * 1024;

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function decodeUtf8(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\ufeff/, '');
  } catch {
    return undefined;
  }
}

function hasShebang(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === 0x23 && data[1] === 0x21;
}

/** Classifies a file relative to the skill root. Executable content is always classified as `script`. */
export function classifySkillFile(path: string, data: Uint8Array): SkillFileKind {
  if (path === 'SKILL.md') return 'skill_md';
  if (path.startsWith('scripts/') || SCRIPT_EXTENSIONS.test(path) || hasShebang(data)) return 'script';
  if (path.startsWith('references/')) return 'reference';
  if (path.startsWith('assets/')) return 'asset';
  return 'other';
}

function toSkillFile(file: TreeFile): SkillFile {
  const kind = classifySkillFile(file.path, file.data);
  const out: SkillFile = { path: file.path, sha256: sha256Hex(file.data), size: file.data.byteLength, kind };
  if (
    file.data.byteLength <= MAX_TEXT_FILE_BYTES &&
    (TEXT_EXTENSIONS.test(file.path) || !/\.[^/]+$/.test(file.path))
  ) {
    const text = decodeUtf8(file.data);
    if (text !== undefined) out.text = text;
  }
  return out;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Lenient normalisation of frontmatter into a manifest; strict checks happen in `validateSkill`. */
export function manifestFromFrontmatter(fm: Record<string, unknown>): SkillManifest {
  const manifest: SkillManifest = { name: str(fm.name) ?? '', description: str(fm.description) ?? '' };
  const license = str(fm.license);
  if (license !== undefined) manifest.license = license;
  const compatibility = str(fm.compatibility);
  if (compatibility !== undefined) manifest.compatibility = compatibility;
  if (fm.metadata && typeof fm.metadata === 'object' && !Array.isArray(fm.metadata)) {
    const md: Record<string, string> = {};
    for (const [k, v] of Object.entries(fm.metadata as Record<string, unknown>)) {
      if (typeof v === 'string') md[k] = v;
      else if (typeof v === 'number' || typeof v === 'boolean') md[k] = String(v);
    }
    manifest.metadata = md;
  }
  const tools = fm['allowed-tools'];
  if (typeof tools === 'string') manifest.allowedTools = tools.split(/\s+/).filter(Boolean);
  else if (Array.isArray(tools))
    manifest.allowedTools = tools.filter((t): t is string => typeof t === 'string');
  return manifest;
}

/**
 * Builds a SkillPackage from files whose paths are already safe and relative to the skill root.
 * Missing or unparsable SKILL.md is recorded in `parseErrors` (validation turns them into errors).
 */
export function buildSkillPackage(dirName: string, files: TreeFile[]): SkillPackage {
  const skillFiles = files.map(toSkillFile).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const skillMd = skillFiles.find((f) => f.kind === 'skill_md');
  const parseErrors: string[] = [];
  let frontmatter: Record<string, unknown> = {};
  let instructions = '';
  if (!skillMd) parseErrors.push('SKILL.md is missing');
  else if (skillMd.text === undefined) parseErrors.push('SKILL.md is not valid UTF-8 text or is too large');
  else {
    const parsed = parseSkillMd(skillMd.text);
    instructions = parsed.body;
    if (parsed.ok) frontmatter = parsed.frontmatter;
    else parseErrors.push(...parsed.errors);
  }
  const pkg: SkillPackage = {
    dirName,
    manifest: manifestFromFrontmatter(frontmatter),
    frontmatter,
    instructions,
    files: skillFiles,
    parseErrors,
  };
  const host = skillFiles.find((f) => f.path === 'studio.skill.json');
  if (host?.text !== undefined) {
    try {
      const value: unknown = JSON.parse(host.text);
      if (value && typeof value === 'object' && !Array.isArray(value))
        pkg.hostConfig = value as Record<string, unknown>;
      else parseErrors.push('studio.skill.json must contain a JSON object');
    } catch {
      parseErrors.push('studio.skill.json is not valid JSON');
    }
  }
  return pkg;
}

/** Stable content hash: sha256 over the sorted (path, sha256) pairs of every file in the package. */
export function contentHash(pkg: Pick<SkillPackage, 'files'>): string {
  const lines = pkg.files
    .map((f) => `${f.path}\u0000${f.sha256}\n`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join('');
  return sha256Hex(lines);
}

export function totalSize(pkg: Pick<SkillPackage, 'files'>): number {
  return pkg.files.reduce((sum, f) => sum + f.size, 0);
}
