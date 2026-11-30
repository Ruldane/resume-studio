import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ArchiveLimits,
  type ArchiveRejection,
  DEFAULT_ARCHIVE_LIMITS,
  pathCollisionKey,
  readZipSafely,
  safeRelativePath,
} from '@resume-studio/security';
import { detectLicenseText, LICENSE_FILE_NAMES, normalizeLicense } from './license';
import { buildSkillPackage, contentHash } from './package';
import type { SkillPackage, TreeFile } from './types';

/** Agent/vendor mirror folders that commonly hold copies of canonical skills. */
export const VENDOR_MIRROR_DIRS = new Set([
  '.agent',
  '.agents',
  '.amp',
  '.augment',
  '.claude',
  '.cline',
  '.codex',
  '.continue',
  '.cursor',
  '.gemini',
  '.github',
  '.goose',
  '.junie',
  '.kilocode',
  '.kiro',
  '.opencode',
  '.qwen',
  '.roo',
  '.trae',
  '.windsurf',
  '.zed',
]);

export interface DiscoveredSkill {
  /** Directory of the skill relative to the tree root ('' for a SKILL.md at the root). */
  dir: string;
  pkg: SkillPackage;
  contentHash: string;
  /** Other directories holding an identical or mirrored copy of this skill. */
  aliases: string[];
  /** Effective license: frontmatter, package LICENSE file, or pack-level LICENSE. */
  license: {
    spdx: string | null;
    declared?: string;
    source: 'frontmatter' | 'package_file' | 'pack_file' | 'none';
  };
}

export interface SkillAlias {
  path: string;
  canonical: string;
  reason: 'identical_content' | 'vendor_mirror';
}

export interface SkillConflict {
  name: string;
  dirs: string[];
  message: string;
}

export interface TreeDiscoveryResult {
  skills: DiscoveredSkill[];
  aliases: SkillAlias[];
  conflicts: SkillConflict[];
  rejected: ArchiveRejection[];
  packLicense: { spdx: string | null; path: string } | null;
}

function isVendorPath(dir: string): boolean {
  return dir.split('/').some((segment) => VENDOR_MIRROR_DIRS.has(segment));
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Lower rank wins: canonical non-vendor `skills/` copies first, then shallow paths, then lexical order. */
function canonicalRank(dir: string): [number, number, number, string] {
  return [isVendorPath(dir) ? 1 : 0, dir.split('/').includes('skills') ? 0 : 1, dir.split('/').length, dir];
}

function compareRank(a: string, b: string): number {
  const ra = canonicalRank(a);
  const rb = canonicalRank(b);
  for (let i = 0; i < 3; i++) {
    const d = (ra[i] as number) - (rb[i] as number);
    if (d !== 0) return d;
  }
  return ra[3] < rb[3] ? -1 : ra[3] > rb[3] ? 1 : 0;
}

/**
 * Finds canonical skill directories (directories containing SKILL.md) in an in-memory file tree, builds packages
 * and deduplicates identical copies and agent-vendor mirrors, preferring the canonical `skills/` copy.
 * Nested skill directories own their files; a parent skill never absorbs a child skill's files.
 */
export function discoverSkillsInTree(input: TreeFile[]): TreeDiscoveryResult {
  const rejected: ArchiveRejection[] = [];
  const files: TreeFile[] = [];
  const seen = new Set<string>();
  for (const file of input) {
    const safe = safeRelativePath(file.path);
    if (!safe.ok) {
      rejected.push({ path: file.path, reason: safe.reason });
      continue;
    }
    const key = pathCollisionKey(safe.path);
    if (seen.has(key)) {
      rejected.push({ path: file.path, reason: 'duplicate path after normalisation' });
      continue;
    }
    seen.add(key);
    files.push({ path: safe.path, data: file.data });
  }

  const skillDirs = files
    .filter((f) => f.path === 'SKILL.md' || f.path.endsWith('/SKILL.md'))
    .map((f) => dirOf(f.path))
    .sort((a, b) => b.length - a.length); // deepest first so nested skills claim their files

  const owned = new Map<string, TreeFile[]>(skillDirs.map((d) => [d, []]));
  for (const file of files) {
    const owner = skillDirs.find((d) => d === '' || file.path.startsWith(`${d}/`));
    if (owner === undefined) continue;
    owned
      .get(owner)
      ?.push({ path: owner === '' ? file.path : file.path.slice(owner.length + 1), data: file.data });
  }

  // Pack-level license at the tree root (or the single top-level folder of an archive).
  let packLicense: TreeDiscoveryResult['packLicense'] = null;
  const topDirs = new Set(files.map((f) => f.path.split('/')[0]));
  const licenseCandidates = files.filter((f) => {
    const d = dirOf(f.path);
    const isRoot = d === '' || (topDirs.size === 1 && d === [...topDirs][0]);
    return isRoot && LICENSE_FILE_NAMES.test(basename(f.path));
  });
  const licenseFile = licenseCandidates[0];
  if (licenseFile)
    packLicense = {
      spdx: detectLicenseText(new TextDecoder().decode(licenseFile.data)),
      path: licenseFile.path,
    };

  const packages = skillDirs.map((dir) => {
    const pkg = buildSkillPackage(dir === '' ? '' : (dir.split('/').pop() ?? ''), owned.get(dir) ?? []);
    return { dir, pkg, hash: contentHash(pkg) };
  });

  // 1) identical content → one canonical copy.
  const byHash = new Map<string, typeof packages>();
  for (const p of packages) byHash.set(p.hash, [...(byHash.get(p.hash) ?? []), p]);
  const aliases: SkillAlias[] = [];
  const canonical: Array<{ dir: string; pkg: SkillPackage; hash: string; aliases: string[] }> = [];
  for (const group of byHash.values()) {
    const sorted = [...group].sort((a, b) => compareRank(a.dir, b.dir));
    const [first, ...rest] = sorted;
    if (!first) continue;
    for (const r of rest) aliases.push({ path: r.dir, canonical: first.dir, reason: 'identical_content' });
    canonical.push({ ...first, aliases: rest.map((r) => r.dir) });
  }

  // 2) same name, different content: vendor mirrors collapse into the non-vendor copy; others are conflicts.
  const conflicts: SkillConflict[] = [];
  const byName = new Map<string, typeof canonical>();
  for (const c of canonical) {
    const key = c.pkg.manifest.name || `dir:${c.dir}`;
    byName.set(key, [...(byName.get(key) ?? []), c]);
  }
  const kept: typeof canonical = [];
  for (const [name, group] of byName) {
    if (group.length === 1) {
      kept.push(...group);
      continue;
    }
    const nonVendor = group.filter((g) => !isVendorPath(g.dir)).sort((a, b) => compareRank(a.dir, b.dir));
    const vendor = group.filter((g) => isVendorPath(g.dir));
    if (nonVendor.length > 0) {
      const primary = nonVendor[0];
      if (primary) {
        for (const v of vendor) {
          aliases.push({ path: v.dir, canonical: primary.dir, reason: 'vendor_mirror' });
          primary.aliases.push(v.dir, ...v.aliases);
        }
      }
      kept.push(...nonVendor);
      if (nonVendor.length > 1) {
        conflicts.push({
          name,
          dirs: nonVendor.map((n) => n.dir),
          message: `Multiple different skills are named "${name}".`,
        });
      }
      if (vendor.length > 0) {
        conflicts.push({
          name,
          dirs: group.map((g) => g.dir),
          message: `Vendor mirror copies of "${name}" differ from the canonical copy; the canonical copy is used.`,
        });
      }
    } else {
      const sorted = [...vendor].sort((a, b) => compareRank(a.dir, b.dir));
      const [primary, ...rest] = sorted;
      if (primary) {
        for (const r of rest) {
          aliases.push({ path: r.dir, canonical: primary.dir, reason: 'vendor_mirror' });
          primary.aliases.push(r.dir, ...r.aliases);
        }
        kept.push(primary);
        if (rest.length > 0)
          conflicts.push({
            name,
            dirs: sorted.map((s) => s.dir),
            message: `Vendor copies of "${name}" differ.`,
          });
      }
    }
  }

  const skills: DiscoveredSkill[] = kept
    .sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0))
    .map((k) => ({
      dir: k.dir,
      pkg: k.pkg,
      contentHash: k.hash,
      aliases: k.aliases.sort(),
      license: effectiveLicense(k.pkg, packLicense),
    }));
  return { skills, aliases, conflicts, rejected, packLicense };
}

function effectiveLicense(
  pkg: SkillPackage,
  pack: TreeDiscoveryResult['packLicense'],
): DiscoveredSkill['license'] {
  const declared = pkg.manifest.license;
  const fromFrontmatter = normalizeLicense(declared);
  if (fromFrontmatter) return { spdx: fromFrontmatter, declared: declared as string, source: 'frontmatter' };
  const file = pkg.files.find((f) => LICENSE_FILE_NAMES.test(f.path));
  const fromFile = file?.text ? detectLicenseText(file.text) : null;
  if (fromFile)
    return declared
      ? { spdx: fromFile, declared, source: 'package_file' }
      : { spdx: fromFile, source: 'package_file' };
  if (pack?.spdx)
    return declared
      ? { spdx: pack.spdx, declared, source: 'pack_file' }
      : { spdx: pack.spdx, source: 'pack_file' };
  return declared ? { spdx: null, declared, source: 'none' } : { spdx: null, source: 'none' };
}

export interface DirectoryReadResult {
  files: TreeFile[];
  rejected: ArchiveRejection[];
}

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);

/**
 * Reads a directory tree with the same limits as archives. Symlinks are rejected (lstat), every resolved path
 * must stay inside the real root, and `.git`/`node_modules` are skipped.
 */
export async function readDirectoryTree(
  absDir: string,
  limits: Partial<ArchiveLimits> = {},
): Promise<DirectoryReadResult> {
  const lim = { ...DEFAULT_ARCHIVE_LIMITS, ...limits };
  const root = await realpath(absDir);
  const files: TreeFile[] = [];
  const rejected: ArchiveRejection[] = [];
  let total = 0;
  let entries = 0;

  async function walk(dir: string): Promise<void> {
    const names = (await readdir(dir)).sort();
    for (const name of names) {
      const abs = join(dir, name);
      const rel = relative(root, abs).split(sep).join('/');
      if (++entries > lim.maxEntries) throw new Error(`Directory has more than ${lim.maxEntries} entries.`);
      const st = await lstat(abs);
      if (st.isSymbolicLink()) {
        rejected.push({ path: rel, reason: 'symbolic links are not allowed' });
        continue;
      }
      const real = await realpath(abs);
      if (real !== root && !real.startsWith(root + sep)) {
        rejected.push({ path: rel, reason: 'path resolves outside the skill root' });
        continue;
      }
      if (st.isDirectory()) {
        if (SKIPPED_DIRS.has(name)) continue;
        await walk(abs);
        continue;
      }
      if (!st.isFile()) {
        rejected.push({ path: rel, reason: 'special files are not allowed' });
        continue;
      }
      const safe = safeRelativePath(rel);
      if (!safe.ok) {
        rejected.push({ path: rel, reason: safe.reason });
        continue;
      }
      if (st.size > lim.maxEntryBytes) {
        rejected.push({ path: rel, reason: `file exceeds ${lim.maxEntryBytes} bytes` });
        continue;
      }
      total += st.size;
      if (total > lim.maxTotalBytes) throw new Error(`Directory exceeds ${lim.maxTotalBytes} bytes.`);
      files.push({ path: safe.path, data: new Uint8Array(await readFile(abs)) });
    }
  }
  await walk(root);
  return { files, rejected };
}

export interface LoadedSkill {
  pkg: SkillPackage;
  contentHash: string;
  rejected: ArchiveRejection[];
}

/** Loads a single skill whose SKILL.md is at the root of `absDir`. Nested skill directories are not absorbed. */
export async function loadSkillFromDirectory(
  absDir: string,
  limits: Partial<ArchiveLimits> = {},
): Promise<LoadedSkill> {
  const { files, rejected } = await readDirectoryTree(absDir, limits);
  const nested = files
    .filter((f) => f.path !== 'SKILL.md' && f.path.endsWith('/SKILL.md'))
    .map((f) => dirOf(f.path));
  const own = files.filter((f) => !nested.some((d) => f.path.startsWith(`${d}/`)));
  const pkg = buildSkillPackage(basename(absDir), own);
  return { pkg, contentHash: contentHash(pkg), rejected };
}

/** Safely reads a ZIP upload and discovers every skill inside it. */
export function loadSkillsFromZip(
  bytes: Uint8Array,
  limits: Partial<ArchiveLimits> = {},
): TreeDiscoveryResult {
  const archive = readZipSafely(bytes, limits);
  const result = discoverSkillsInTree(archive.files);
  return { ...result, rejected: [...archive.rejected, ...result.rejected] };
}

/** Builds a package from a single pasted SKILL.md. The directory name defaults to the frontmatter name. */
export function loadSkillFromMarkdown(text: string, nameHint?: string): LoadedSkill {
  const data = new TextEncoder().encode(text);
  const probe = buildSkillPackage('', [{ path: 'SKILL.md', data }]);
  const dirName = nameHint ?? probe.manifest.name;
  const pkg = dirName === '' ? probe : { ...probe, dirName };
  return { pkg, contentHash: contentHash(pkg), rejected: [] };
}

/** Absolute path of the shipped built-in skill library (packages/skills/builtin). */
export function builtinSkillsRoot(): string {
  // Bundlers (Turbopack) may rewrite import.meta.url to a virtual path or try to resolve the directory as a
  // module, so the computed path is validated and we fall back to an env override or a walk up from cwd.
  const rel = ['..', 'builtin'].join('/');
  try {
    const p = fileURLToPath(new URL(rel, import.meta.url));
    if (existsSync(join(p, 'PACK.json'))) return p;
  } catch {
    // fall through
  }
  const env = process.env.SKILLS_BUILTIN_ROOT;
  if (env && existsSync(env)) return env;
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, 'packages', 'skills', 'builtin');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Built-in skill library not found; set SKILLS_BUILTIN_ROOT.');
}

export interface BuiltinPack {
  manifest: Record<string, unknown> | null;
  skills: LoadedSkill[];
  rejected: ArchiveRejection[];
}

/** Loads every built-in skill directory (each has SKILL.md and optionally studio.skill.json). */
export async function loadBuiltinSkills(root: string = builtinSkillsRoot()): Promise<BuiltinPack> {
  const dirents = await readdir(root, { withFileTypes: true });
  const skills: LoadedSkill[] = [];
  const rejected: ArchiveRejection[] = [];
  for (const d of dirents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (d.isSymbolicLink()) {
      rejected.push({ path: d.name, reason: 'symbolic links are not allowed' });
      continue;
    }
    if (!d.isDirectory()) continue;
    const dir = join(root, d.name);
    const hasSkill = await lstat(join(dir, 'SKILL.md')).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!hasSkill) continue;
    const loaded = await loadSkillFromDirectory(dir);
    skills.push(loaded);
    rejected.push(...loaded.rejected.map((r) => ({ path: `${d.name}/${r.path}`, reason: r.reason })));
  }
  let manifest: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(await readFile(join(root, 'PACK.json'), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      manifest = parsed as Record<string, unknown>;
  } catch {
    manifest = null;
  }
  return { manifest, skills, rejected };
}
