import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillGenerateOutput } from '@resume-studio/ai';
import {
  applications,
  careerProfiles,
  type Db,
  type DbOrTx,
  skillBindings,
  skillPacks,
  skills,
  skillVersions,
  workflowVersions,
} from '@resume-studio/db';
import { DomainError, type WorkflowNode } from '@resume-studio/domain';
import {
  ArchiveError,
  type AuditFinding,
  assembleSkillContext,
  auditSkill,
  buildSkillPackage,
  DEFAULT_IMPORTED_GRANTS,
  type DiscoveredSkill,
  decideImportStatus,
  discoverSkillsInTree,
  effectivePermissions,
  type FetchLike,
  fetchGithubRepoSnapshot,
  type HostPermission,
  contentHash as hashPackage,
  isHostPermission,
  loadBuiltinSkills,
  loadSkillFromMarkdown,
  loadSkillsFromZip,
  manifestFromFrontmatter,
  mapAllowedToolsToRequests,
  normalizeLicense,
  type PackImportPreview,
  parseGithubUrl,
  previewImport,
  readDirectoryTree,
  type SelectedSkill,
  type SkillFile,
  type SkillPackage,
  selectSkills,
  sha256Hex,
  type TreeDiscoveryResult,
  type TreeFile,
  validateSkill,
} from '@resume-studio/skills';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { type Actor, candidateInScope, requireUserOrScope, requireWrite, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { buildSkillMarkdown, diffLines, slugify } from './skills-text';

// ───────────────────────────── constants & public types ─────────────────────────────

export const MAX_SKILL_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_SKILL_MARKDOWN_BYTES = 128 * 1024;
const MAX_REFERENCE_FILES = 20;
const MAX_REFERENCE_BYTES = 64 * 1024;
const BUILTIN_PACK_FALLBACK = {
  slug: 'resume-studio-intelligence',
  name: 'Resume Studio Intelligence Pack',
  namespace: 'resume-studio',
  license: 'Proprietary-ResumeStudio-Builtin',
};

/** Operations that produce or repair candidate-facing text: mandatory gates always apply to these. */
const DRAFT_OPERATIONS = new Set([
  'resume_draft',
  'letter_draft',
  'answer_draft',
  'repair_proposal',
  'fact_review',
  'consistency_review',
  'resume_strategy',
  'letter_strategy',
]);

export type SkillStatus = 'enabled' | 'disabled' | 'quarantined' | 'archived';
export type BindingScopeType = 'workspace' | 'candidate' | 'profile' | 'application' | 'workflow';
export type BindingModeInput = 'include' | 'available' | 'exclude';

export interface ImportOrigin {
  kind: 'zip' | 'markdown' | 'github' | 'curated';
  url?: string;
  /** Requested or curated ref (a commit SHA for pinned imports). */
  ref?: string;
  /** Resolved immutable commit SHA (GitHub). */
  sha?: string;
  archiveSha256?: string;
  filename?: string;
  curatedId?: string;
  dir?: string;
}

export type ImportSource =
  | { kind: 'zip'; bytes: Uint8Array; filename?: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'github'; url: string; ref?: string }
  | { kind: 'curated'; id: string };

export interface VersionHost {
  state: 'draft' | 'published';
  /** Host configuration from studio.skill.json (never authoritative for imported skills). */
  studio: Record<string, unknown>;
  origin?: ImportOrigin;
  review?: { acknowledgedAt: string; acknowledgedBy: string; codes: string[] };
  unmappedTools: string[];
  scriptsEnabled: false;
}

interface StoredFile {
  path: string;
  sha256: string;
  size: number;
  kind: string;
  content?: string;
}

export interface SkillVersionSummary {
  id: string;
  version: number;
  state: 'draft' | 'published';
  contentHash: string;
  name: string;
  description: string;
  license: string | null;
  requestedTools: string[];
  grantedPermissions: string[];
  sourceUrl: string | null;
  sourceRef: string | null;
  findingCounts: { block: number; warn: number; info: number };
  createdAt: Date;
}

export interface SkillVersionView extends SkillVersionSummary {
  skillId: string;
  frontmatter: Record<string, unknown>;
  instructions: string;
  files: Array<{ path: string; sha256: string; size: number; kind: string; hasContent: boolean }>;
  findings: AuditFinding[];
  testResults: unknown;
  host: VersionHost;
}

export interface SkillListItem {
  id: string;
  namespace: string;
  slug: string;
  origin: 'builtin' | 'imported' | 'user';
  status: SkillStatus;
  trust: string;
  mandatory: boolean;
  pack: { id: string; name: string; slug: string } | null;
  version: SkillVersionSummary | null;
  versionCount: number;
  hasDraft: boolean;
  bindingCount: number;
  updatedAt: Date;
}

export interface SkillListFilter {
  status?: SkillStatus;
  origin?: 'builtin' | 'imported' | 'user';
  packId?: string;
  q?: string;
}

export interface PackView {
  id: string;
  slug: string;
  name: string;
  origin: 'builtin' | 'imported' | 'user';
  sourceUrl: string | null;
  sourceRef: string | null;
  license: string | null;
  enabled: boolean;
  counts: Record<SkillStatus, number> & { total: number };
  createdAt: Date;
}

export interface BindingView {
  id: string;
  skillId: string;
  skillName: string;
  scopeType: BindingScopeType;
  scopeId: string | null;
  mode: BindingModeInput;
  priority: number;
  pinnedVersionId: string | null;
  enabled: boolean;
}

export interface BindInput {
  scopeType: BindingScopeType;
  scopeId?: string;
  mode: BindingModeInput;
  priority?: number;
  /** A published version id to pin, or null/undefined for "latest published". */
  pinnedVersionId?: string | null;
}

export interface ImportPreviewResult {
  origin: ImportOrigin;
  packSlug: string;
  packName: string;
  preview: PackImportPreview;
  /** Skills of this pack that are already in the workspace. */
  existing: Array<{ dir: string; skillId: string; status: SkillStatus; identical: boolean }>;
}

export interface ImportResult {
  packId: string;
  packSlug: string;
  origin: ImportOrigin;
  imported: Array<{
    skillId: string;
    versionId: string;
    name: string;
    dir: string;
    version: number;
    status: SkillStatus;
    findings: { block: number; warn: number; info: number };
  }>;
  skipped: Array<{ name: string; dir: string; reason: string }>;
}

export interface CuratedPack {
  id: string;
  name: string;
  url: string;
  ref: string;
  license: string;
  description: string;
  available: boolean;
}

export interface SkillEvaluationRequest {
  skill: { id: string; name: string; versionId: string; version: number };
  instructions: string;
  cases: unknown[];
  request?: string;
}
export interface SkillEvaluationResult {
  status: 'passed' | 'failed' | 'unavailable';
  summary: string;
  details?: unknown;
}
/** Hook for an AI-run skill evaluation. Supplied by the run engine; absent means "unavailable", never "passed". */
export type SkillEvaluationHook = (
  actor: Actor,
  input: SkillEvaluationRequest,
) => Promise<SkillEvaluationResult>;

export interface SkillServiceOptions {
  /** Injectable fetch for GitHub imports (tests never use the network). */
  fetch?: FetchLike;
  /** Override the fixed root of curated packs (tests/deployments); keyed by curated pack id. */
  curatedRoots?: Record<string, string>;
  aiEvaluation?: SkillEvaluationHook;
}

export interface SkillTestResult {
  versionId: string;
  version: number;
  passed: boolean;
  validation: { valid: boolean; errors: unknown[]; warnings: unknown[] };
  audit: { blocking: number; warnings: number; findings: AuditFinding[] };
  cases: { present: boolean; valid?: boolean; count?: number; issues?: string[] };
  permissions: {
    requested: string[];
    granted: string[];
    effective: string[];
    denied: Array<{ permission: string; reason: string }>;
  };
  relevance: { selected: boolean; reason: string };
  contextPreview: { text: string; approxTokens: number; truncated: boolean };
  ai: { status: 'passed' | 'failed' | 'unavailable'; summary: string; details?: unknown };
  ranAt: string;
}

/** Context handed over by the run engine. Extra optional fields are additive. */
export interface RunSkillContext {
  candidateId?: string;
  profileId?: string;
  operation: string;
  request: string;
  /** `<workflowVersionId>:<nodeId>`, or a bare node id together with `workflowVersionId`. */
  workflowStepId?: string;
  workflowVersionId?: string;
  workflowId?: string;
  applicationId?: string;
}

export interface RunSkill {
  skillId: string;
  versionId: string;
  name: string;
  instructions: string;
  references?: { path: string; text: string }[];
  permissions: string[];
}

/** Shape expected by the run engine (copied from the runtime agent's interface). */
export interface RunSkillSource {
  select(actor: Actor, ctx: RunSkillContext): Promise<RunSkill[]>;
}

export interface RunSelection {
  skills: RunSkill[];
  selected: Array<{ skillId: string; versionId: string; via: SelectedSkill['via']; reasons: string[] }>;
  excluded: Array<{ skillId: string; reason: string }>;
}

// ───────────────────────────── helpers ─────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enc = new TextEncoder();

function notFound(what = 'Skill'): DomainError {
  return new DomainError('not_found', `${what} not found.`);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function countFindings(findings: readonly AuditFinding[]) {
  return {
    block: findings.filter((f) => f.severity === 'block').length,
    warn: findings.filter((f) => f.severity === 'warn').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };
}

function readHost(raw: unknown): VersionHost {
  const h = (raw && typeof raw === 'object' ? raw : {}) as Partial<VersionHost>;
  return {
    state: h.state === 'draft' ? 'draft' : 'published',
    studio: h.studio && typeof h.studio === 'object' ? h.studio : {},
    ...(h.origin ? { origin: h.origin } : {}),
    ...(h.review ? { review: h.review } : {}),
    unmappedTools: Array.isArray(h.unmappedTools) ? h.unmappedTools : [],
    scriptsEnabled: false,
  };
}

type VersionRow = typeof skillVersions.$inferSelect;
type SkillRow = typeof skills.$inferSelect;
type PackRow = typeof skillPacks.$inferSelect;

function summaryOf(
  row: Pick<
    VersionRow,
    | 'id'
    | 'version'
    | 'contentHash'
    | 'name'
    | 'description'
    | 'license'
    | 'requestedTools'
    | 'grantedPermissions'
    | 'sourceUrl'
    | 'sourceRef'
    | 'auditFindings'
    | 'host'
    | 'createdAt'
  >,
): SkillVersionSummary {
  return {
    id: row.id,
    version: row.version,
    state: readHost(row.host).state,
    contentHash: row.contentHash,
    name: row.name,
    description: row.description,
    license: row.license,
    requestedTools: row.requestedTools,
    grantedPermissions: row.grantedPermissions,
    sourceUrl: row.sourceUrl,
    sourceRef: row.sourceRef,
    findingCounts: countFindings((row.auditFindings ?? []) as AuditFinding[]),
    createdAt: row.createdAt,
  };
}

function viewOf(row: VersionRow): SkillVersionView {
  const files = (row.files ?? []) as StoredFile[];
  return {
    ...summaryOf(row),
    skillId: row.skillId,
    frontmatter: (row.frontmatter ?? {}) as Record<string, unknown>,
    instructions: row.instructions,
    files: files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      size: f.size,
      kind: f.kind,
      hasContent: f.content !== undefined,
    })),
    findings: (row.auditFindings ?? []) as AuditFinding[],
    testResults: row.testResults ?? null,
    host: readHost(row.host),
  };
}

/** File-level and SKILL.md text diff between two stored versions (pure; used before a new version is enabled). */
function diffRows(from: VersionRow, to: VersionRow) {
  const skillText = (v: VersionRow) => {
    const f = ((v.files ?? []) as StoredFile[]).find((x) => x.path === 'SKILL.md');
    return f?.content ?? `---\n${JSON.stringify(v.frontmatter, null, 2)}\n---\n\n${v.instructions}`;
  };
  const fromFiles = new Map(((from.files ?? []) as StoredFile[]).map((f) => [f.path, f]));
  const toFiles = new Map(((to.files ?? []) as StoredFile[]).map((f) => [f.path, f]));
  const added = [...toFiles.keys()].filter((p) => !fromFiles.has(p));
  const removed = [...fromFiles.keys()].filter((p) => !toFiles.has(p));
  const changed = [...toFiles.keys()].filter(
    (p) => fromFiles.has(p) && fromFiles.get(p)?.sha256 !== toFiles.get(p)?.sha256,
  );
  const MAX_FILE_DIFFS = 20;
  const MAX_DIFF_LINES = 400;
  const fileDiffs = [
    ...added.map((p) => ({ path: p, status: 'added' as const })),
    ...removed.map((p) => ({ path: p, status: 'removed' as const })),
    ...changed.map((p) => ({ path: p, status: 'changed' as const })),
  ]
    .filter((d) => d.path !== 'SKILL.md')
    .slice(0, MAX_FILE_DIFFS)
    .map((d) => {
      const a = fromFiles.get(d.path)?.content;
      const b = toFiles.get(d.path)?.content;
      const script = (toFiles.get(d.path) ?? fromFiles.get(d.path))?.kind === 'script';
      if (a === undefined && b === undefined)
        return { ...d, binary: true, script, lines: [] as ReturnType<typeof diffLines> };
      return {
        ...d,
        binary: false,
        script,
        lines: diffLines(a ?? '', b ?? '')
          .filter((l) => l.type !== 'same')
          .slice(0, MAX_DIFF_LINES),
      };
    });
  return {
    from: { id: from.id, version: from.version },
    to: { id: to.id, version: to.version },
    lines: diffLines(skillText(from), skillText(to)),
    changes: {
      license: from.license === to.license ? null : { from: from.license, to: to.license },
      requestedTools: {
        added: to.requestedTools.filter((p) => !from.requestedTools.includes(p)),
        removed: from.requestedTools.filter((p) => !to.requestedTools.includes(p)),
      },
      files: { added, removed, changed },
    },
    fileDiffs,
  };
}

/** Rebuilds a SkillPackage from a stored version (no re-parsing of untrusted bytes, no I/O). */
function pkgFromVersion(row: VersionRow, dirName: string): SkillPackage {
  const stored = (row.files ?? []) as StoredFile[];
  const fm = (row.frontmatter ?? {}) as Record<string, unknown>;
  const files: SkillFile[] = stored.map((f) => ({
    path: f.path,
    sha256: f.sha256,
    size: f.size,
    kind: f.kind as SkillFile['kind'],
    ...(f.content !== undefined ? { text: f.content } : {}),
  }));
  const studio = readHost(row.host).studio;
  return {
    dirName,
    manifest: manifestFromFrontmatter(fm),
    frontmatter: fm,
    instructions: row.instructions,
    files,
    parseErrors: [],
    ...(Object.keys(studio).length > 0 ? { hostConfig: studio } : {}),
  };
}

function storedFiles(pkg: SkillPackage): StoredFile[] {
  return pkg.files.map((f) => ({
    path: f.path,
    sha256: f.sha256,
    size: f.size,
    kind: f.kind,
    ...(f.text !== undefined ? { content: f.text } : {}),
  }));
}

function isMandatory(skill: Pick<SkillRow, 'origin' | 'trust'>, host: VersionHost): boolean {
  return skill.origin === 'builtin' && skill.trust === 'host' && host.studio.mandatory === true;
}

function isPinnedSkill(
  skill: Pick<SkillRow, 'currentVersionId'>,
  published: Array<{ id: string; version: number }>,
): boolean {
  if (!skill.currentVersionId || published.length === 0) return false;
  const latest = published.reduce((a, b) => (b.version > a.version ? b : a));
  return latest.id !== skill.currentVersionId;
}

let builtinPackPromise: ReturnType<typeof loadBuiltinSkills> | null = null;
function loadBuiltinPack() {
  builtinPackPromise ??= loadBuiltinSkills();
  return builtinPackPromise;
}

const CURATED_DEFS = [
  {
    id: 'resumeskills',
    name: 'ResumeSkills (community pack)',
    url: 'https://github.com/paramchoudhary/resumeskills',
    ref: '74ae19e',
    license: 'MIT',
    description:
      'Community resume and job-search skills, pinned to commit 74ae19e. Imported disabled; skills that conflict with the non-fabrication policy are quarantined.',
    relativeDir: 'packages/test-fixtures/upstream/resumeskills-74ae19e',
  },
] as const;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Fixed, code-defined locations only; no user-supplied path ever reaches this function. */
function locateCurated(def: (typeof CURATED_DEFS)[number], override?: string): string | null {
  const candidates: string[] = [];
  if (override) candidates.push(override);
  try {
    candidates.push(
      fileURLToPath(
        new URL(`../../test-fixtures/upstream/${def.relativeDir.split('/').pop()}`, import.meta.url),
      ),
    );
  } catch {
    // import.meta.url can be rewritten by bundlers; fall through to the cwd walk.
  }
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    candidates.push(join(dir, def.relativeDir));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return candidates.map((c) => resolve(c)).find(isDirectory) ?? null;
}

function utf8Size(text: string): number {
  return enc.encode(text).byteLength;
}

function validateReferences(refs: ReadonlyArray<{ path: string; text: string }> | undefined): TreeFile[] {
  const out: TreeFile[] = [];
  if (!refs) return out;
  if (refs.length > MAX_REFERENCE_FILES)
    throw new DomainError('validation_failed', `At most ${MAX_REFERENCE_FILES} reference files are allowed.`);
  const seen = new Set<string>();
  for (const r of refs) {
    if (!/^references\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(md|txt)$/.test(r.path))
      throw new DomainError(
        'validation_failed',
        `Reference "${r.path}" must be a .md or .txt file directly inside references/.`,
      );
    if (seen.has(r.path.toLowerCase()))
      throw new DomainError('validation_failed', `Duplicate reference ${r.path}.`);
    seen.add(r.path.toLowerCase());
    if (utf8Size(r.text) > MAX_REFERENCE_BYTES)
      throw new DomainError(
        'validation_failed',
        `Reference ${r.path} exceeds ${MAX_REFERENCE_BYTES / 1024} KiB.`,
      );
    out.push({ path: r.path, data: enc.encode(r.text) });
  }
  return out;
}

// ───────────────────────────── service ─────────────────────────────

export function createSkillService(db: Db, options: SkillServiceOptions = {}) {
  const ensured = new Map<string, Promise<unknown>>();

  async function loadSkill(d: DbOrTx, actor: Actor, id: string): Promise<SkillRow> {
    if (!UUID.test(id)) throw notFound();
    const [row] = await d
      .select()
      .from(skills)
      .where(and(eq(skills.id, id), eq(skills.workspaceId, actor.workspaceId)));
    if (!row) throw notFound();
    return row;
  }

  async function loadVersions(d: DbOrTx, skillId: string): Promise<VersionRow[]> {
    return d
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.skillId, skillId))
      .orderBy(desc(skillVersions.version));
  }

  async function loadVersion(
    d: DbOrTx,
    actor: Actor,
    skillId: string,
    versionId: string,
  ): Promise<VersionRow> {
    if (!UUID.test(versionId)) throw notFound('Version');
    const [row] = await d
      .select()
      .from(skillVersions)
      .where(
        and(
          eq(skillVersions.id, versionId),
          eq(skillVersions.skillId, skillId),
          eq(skillVersions.workspaceId, actor.workspaceId),
        ),
      );
    if (!row) throw notFound('Version');
    return row;
  }

  async function currentVersionOf(d: DbOrTx, skill: SkillRow): Promise<VersionRow | null> {
    if (!skill.currentVersionId) return null;
    const [row] = await d.select().from(skillVersions).where(eq(skillVersions.id, skill.currentVersionId));
    return row ?? null;
  }

  async function refreshPack(d: DbOrTx, packId: string | null) {
    if (!packId) return;
    const rows = await d.select({ status: skills.status }).from(skills).where(eq(skills.packId, packId));
    await d
      .update(skillPacks)
      .set({ enabled: rows.some((r) => r.status === 'enabled') })
      .where(eq(skillPacks.id, packId));
  }

  async function requireMandatoryFree(d: DbOrTx, skill: SkillRow, action: string) {
    if (skill.origin !== 'builtin') return;
    const cur = await currentVersionOf(d, skill);
    if (cur && isMandatory(skill, readHost(cur.host)))
      throw new DomainError(
        'policy_blocked',
        `"${cur.name}" is a mandatory policy gate and cannot be ${action}.`,
      );
  }

  function grantsFor(
    origin: SkillRow['origin'],
    requested: string[],
    studio: Record<string, unknown>,
  ): string[] {
    if (origin === 'builtin') {
      const declared = Array.isArray(studio.permissions)
        ? (studio.permissions as unknown[]).filter((p): p is string => typeof p === 'string')
        : requested;
      return declared.filter((p) => isHostPermission(p) && p !== 'script:execute');
    }
    return [...DEFAULT_IMPORTED_GRANTS];
  }

  function requestsFor(
    pkg: SkillPackage,
    origin: SkillRow['origin'],
  ): { requested: HostPermission[]; unmapped: string[] } {
    if (origin === 'builtin') {
      const raw: unknown = pkg.hostConfig?.permissions;
      const declared = Array.isArray(raw)
        ? raw.filter((p): p is HostPermission => typeof p === 'string' && isHostPermission(p))
        : [];
      return { requested: declared, unmapped: [] };
    }
    return mapAllowedToolsToRequests(pkg.manifest.allowedTools);
  }

  interface NewVersionInput {
    workspaceId: string;
    skillId: string;
    version: number;
    pkg: SkillPackage;
    state: 'draft' | 'published';
    findings: AuditFinding[];
    license: string | null;
    sourceUrl?: string | null;
    sourceRef?: string | null;
    origin: SkillRow['origin'];
    importOrigin?: ImportOrigin;
  }

  function versionValues(i: NewVersionInput): typeof skillVersions.$inferInsert {
    const { requested, unmapped } = requestsFor(i.pkg, i.origin);
    const studio = i.pkg.hostConfig ?? {};
    const host: VersionHost = {
      state: i.state,
      // Host config from imported packs is stored for display only; it is never treated as authority.
      studio: i.origin === 'builtin' ? studio : {},
      ...(i.importOrigin ? { origin: i.importOrigin } : {}),
      unmappedTools: unmapped,
      scriptsEnabled: false,
    };
    return {
      workspaceId: i.workspaceId,
      skillId: i.skillId,
      version: i.version,
      contentHash: hashPackage(i.pkg),
      name: i.pkg.manifest.name || i.pkg.dirName,
      description: i.pkg.manifest.description,
      license: i.license,
      frontmatter: i.pkg.frontmatter,
      instructions: i.pkg.instructions,
      files: storedFiles(i.pkg),
      requestedTools: requested,
      grantedPermissions: grantsFor(i.origin, requested, studio),
      sourceUrl: i.sourceUrl ?? null,
      sourceRef: i.sourceRef ?? null,
      auditFindings: i.findings,
      host,
    };
  }

  // ───── built-ins ─────

  async function registerBuiltins(workspaceId: string) {
    const pack = await loadBuiltinPack();
    const m = (pack.manifest ?? {}) as Record<string, unknown>;
    const slug = str(m.slug) ?? BUILTIN_PACK_FALLBACK.slug;
    const namespace = str(m.namespace) ?? BUILTIN_PACK_FALLBACK.namespace;
    const license = str(m.license) ?? BUILTIN_PACK_FALLBACK.license;
    return db.transaction(async (tx) => {
      let [packRow] = await tx
        .select()
        .from(skillPacks)
        .where(and(eq(skillPacks.workspaceId, workspaceId), eq(skillPacks.slug, slug)));
      if (!packRow) {
        [packRow] = await tx
          .insert(skillPacks)
          .values({
            workspaceId,
            slug,
            name: str(m.name) ?? BUILTIN_PACK_FALLBACK.name,
            origin: 'builtin',
            sourceRef: str(m.version) ?? null,
            license,
            enabled: true,
          })
          .onConflictDoNothing()
          .returning();
        if (!packRow)
          [packRow] = await tx
            .select()
            .from(skillPacks)
            .where(and(eq(skillPacks.workspaceId, workspaceId), eq(skillPacks.slug, slug)));
      }
      const existing = await tx
        .select()
        .from(skills)
        .where(and(eq(skills.workspaceId, workspaceId), eq(skills.namespace, namespace)));
      let registered = 0;
      let updated = 0;
      for (const loaded of pack.skills) {
        const name = loaded.pkg.manifest.name;
        if (!name) continue;
        const findings = auditSkill(loaded.pkg, { license });
        const prior = existing.find((s) => s.slug === name);
        if (!prior) {
          const [row] = await tx
            .insert(skills)
            .values({
              workspaceId,
              namespace,
              slug: name,
              packId: packRow!.id,
              origin: 'builtin',
              status: 'enabled',
              trust: 'host',
            })
            .onConflictDoNothing()
            .returning();
          if (!row) continue;
          const [v] = await tx
            .insert(skillVersions)
            .values(
              versionValues({
                workspaceId,
                skillId: row.id,
                version: 1,
                pkg: loaded.pkg,
                state: 'published',
                findings,
                license,
                sourceRef: str(m.version) ?? null,
                origin: 'builtin',
              }),
            )
            .returning();
          await tx.update(skills).set({ currentVersionId: v!.id }).where(eq(skills.id, row.id));
          registered++;
          continue;
        }
        const [latest] = await tx
          .select()
          .from(skillVersions)
          .where(eq(skillVersions.skillId, prior.id))
          .orderBy(desc(skillVersions.version))
          .limit(1);
        if (latest && latest.contentHash === hashPackage(loaded.pkg)) continue;
        const [v] = await tx
          .insert(skillVersions)
          .values(
            versionValues({
              workspaceId,
              skillId: prior.id,
              version: (latest?.version ?? 0) + 1,
              pkg: loaded.pkg,
              state: 'published',
              findings,
              license,
              sourceRef: str(m.version) ?? null,
              origin: 'builtin',
            }),
          )
          .returning();
        // A skill that an operator pinned to an older version stays pinned.
        if (!latest || prior.currentVersionId === latest.id)
          await tx
            .update(skills)
            .set({ currentVersionId: v!.id, updatedAt: new Date() })
            .where(eq(skills.id, prior.id));
        updated++;
      }
      return { packId: packRow!.id, registered, updated };
    });
  }

  function ensureBuiltins(workspaceId: string) {
    let p = ensured.get(workspaceId);
    if (!p) {
      p = registerBuiltins(workspaceId).catch((err) => {
        ensured.delete(workspaceId);
        throw err;
      });
      ensured.set(workspaceId, p);
    }
    return p;
  }

  // ───── import ─────

  async function resolveSource(source: ImportSource): Promise<{
    discovery: TreeDiscoveryResult;
    origin: ImportOrigin;
    packSlug: string;
    packName: string;
    sourceUrl: string | null;
    sourceRef: string | null;
  }> {
    if (source.kind === 'zip') {
      if (source.bytes.byteLength > MAX_SKILL_ZIP_BYTES)
        throw new DomainError('payload_too_large', 'Skill archives can be at most 20 MB.');
      let discovery: TreeDiscoveryResult;
      try {
        discovery = loadSkillsFromZip(source.bytes);
      } catch (e) {
        if (e instanceof ArchiveError) throw new DomainError('bad_request', e.message);
        throw new DomainError('bad_request', 'The archive could not be read.');
      }
      const base = (source.filename ?? 'uploaded-pack').replace(/\.zip$/i, '').slice(0, 80);
      const slug = slugify(base) || 'uploaded-pack';
      return {
        discovery,
        origin: {
          kind: 'zip',
          archiveSha256: sha256Hex(source.bytes),
          ...(source.filename ? { filename: source.filename.slice(0, 120) } : {}),
        },
        packSlug: slug,
        packName: base || 'Uploaded pack',
        sourceUrl: null,
        sourceRef: null,
      };
    }
    if (source.kind === 'markdown') {
      if (utf8Size(source.text) > MAX_SKILL_MARKDOWN_BYTES)
        throw new DomainError('payload_too_large', 'A single SKILL.md can be at most 128 KiB.');
      const loaded = loadSkillFromMarkdown(source.text);
      const declared = loaded.pkg.manifest.license;
      const spdx = normalizeLicense(declared);
      const ds: DiscoveredSkill = {
        dir: '',
        pkg: loaded.pkg,
        contentHash: loaded.contentHash,
        aliases: [],
        license: spdx
          ? { spdx, declared: declared as string, source: 'frontmatter' }
          : declared
            ? { spdx: null, declared, source: 'none' }
            : { spdx: null, source: 'none' },
      };
      return {
        discovery: { skills: [ds], aliases: [], conflicts: [], rejected: [], packLicense: null },
        origin: { kind: 'markdown', archiveSha256: sha256Hex(source.text) },
        packSlug: 'pasted-skills',
        packName: 'Pasted skills',
        sourceUrl: null,
        sourceRef: null,
      };
    }
    if (source.kind === 'github') {
      const parsed = parseGithubUrl(source.url);
      if (!parsed)
        throw new DomainError(
          'bad_request',
          'Enter a GitHub repository URL like https://github.com/owner/repo.',
        );
      const ref = source.ref ?? parsed.ref ?? 'HEAD';
      let snap: Awaited<ReturnType<typeof fetchGithubRepoSnapshot>>;
      try {
        snap = await fetchGithubRepoSnapshot({
          owner: parsed.owner,
          repo: parsed.repo,
          ref,
          ...(parsed.subdirectory ? { subdirectory: parsed.subdirectory } : {}),
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
      } catch (e) {
        throw new DomainError(
          'unavailable',
          e instanceof Error ? e.message : 'GitHub could not be reached.',
          undefined,
          true,
        );
      }
      const discovery = discoverSkillsInTree(snap.files);
      discovery.rejected = [...snap.rejected, ...discovery.rejected];
      const slug =
        slugify(`${parsed.owner}-${parsed.repo}${parsed.subdirectory ? `-${parsed.subdirectory}` : ''}`) ||
        'github-pack';
      return {
        discovery,
        origin: {
          kind: 'github',
          url: `https://github.com/${parsed.owner}/${parsed.repo}`,
          ref,
          sha: snap.sha,
          archiveSha256: snap.archiveSha256,
        },
        packSlug: slug,
        packName: `${parsed.owner}/${parsed.repo}`,
        sourceUrl: snap.sourceUrl,
        sourceRef: snap.sha,
      };
    }
    const def = CURATED_DEFS.find((d) => d.id === source.id);
    if (!def) throw new DomainError('not_found', 'Unknown curated pack.');
    const root = locateCurated(def, options.curatedRoots?.[def.id]);
    if (!root) throw new DomainError('unavailable', 'The curated pack is not available on this server.');
    const tree = await readDirectoryTree(root);
    const discovery = discoverSkillsInTree(tree.files);
    discovery.rejected = [...tree.rejected, ...discovery.rejected];
    const manifest = tree.files
      .map((f) => `${f.path}:${sha256Hex(f.data)}`)
      .sort()
      .join('\n');
    return {
      discovery,
      origin: {
        kind: 'curated',
        curatedId: def.id,
        url: def.url,
        ref: def.ref,
        archiveSha256: sha256Hex(manifest),
      },
      packSlug: def.id,
      packName: def.name,
      sourceUrl: def.url,
      sourceRef: def.ref,
    };
  }

  function skillSlugFor(ds: DiscoveredSkill): string {
    const name = ds.pkg.manifest.name;
    if (name && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64) return name;
    return slugify(name || ds.pkg.dirName || ds.dir) || `skill-${ds.contentHash.slice(0, 8)}`;
  }

  async function previewImportImpl(actor: Actor, source: ImportSource): Promise<ImportPreviewResult> {
    const resolved = await resolveSource(source);
    const preview = previewImport(resolved.discovery);
    const rows = await db
      .select()
      .from(skills)
      .where(and(eq(skills.workspaceId, actor.workspaceId), eq(skills.namespace, resolved.packSlug)));
    const existing: ImportPreviewResult['existing'] = [];
    for (const ds of resolved.discovery.skills) {
      const row = rows.find((r) => r.slug === skillSlugFor(ds));
      if (!row) continue;
      const cur = await currentVersionOf(db, row);
      existing.push({
        dir: ds.dir,
        skillId: row.id,
        status: row.status,
        identical: cur?.contentHash === ds.contentHash,
      });
    }
    return {
      origin: resolved.origin,
      packSlug: resolved.packSlug,
      packName: resolved.packName,
      preview,
      existing,
    };
  }

  async function importSkillsImpl(
    actor: Actor,
    source: ImportSource,
    opts: { select?: string[]; expectedArchiveSha256?: string } = {},
  ): Promise<ImportResult> {
    requireWriteOrScope(actor, 'skills:write');
    const resolved = await resolveSource(source);
    if (opts.expectedArchiveSha256 && opts.expectedArchiveSha256 !== resolved.origin.archiveSha256)
      throw new DomainError(
        'conflict',
        'The source changed since the preview. Review the preview again before importing.',
      );
    const preview = previewImport(resolved.discovery);
    const wanted = opts.select ? new Set(opts.select) : null;
    const chosen = preview.skills.filter((s) => !wanted || wanted.has(s.dir));
    if (chosen.length === 0) throw new DomainError('bad_request', 'Select at least one skill to import.');

    const result = await db.transaction(async (tx) => {
      let [pack] = await tx
        .select()
        .from(skillPacks)
        .where(and(eq(skillPacks.workspaceId, actor.workspaceId), eq(skillPacks.slug, resolved.packSlug)));
      let packSlug = resolved.packSlug;
      if (pack && pack.origin !== 'imported') {
        packSlug = `${resolved.packSlug}-imported`;
        [pack] = await tx
          .select()
          .from(skillPacks)
          .where(and(eq(skillPacks.workspaceId, actor.workspaceId), eq(skillPacks.slug, packSlug)));
      }
      const packLicense = resolved.discovery.packLicense?.spdx ?? null;
      if (!pack) {
        [pack] = await tx
          .insert(skillPacks)
          .values({
            workspaceId: actor.workspaceId,
            slug: packSlug,
            name: resolved.packName,
            origin: 'imported',
            sourceUrl: resolved.sourceUrl,
            sourceRef: resolved.sourceRef,
            license: packLicense,
            enabled: false,
          })
          .returning();
      } else {
        await tx
          .update(skillPacks)
          .set({ sourceUrl: resolved.sourceUrl, sourceRef: resolved.sourceRef, license: packLicense })
          .where(eq(skillPacks.id, pack.id));
      }
      const imported: ImportResult['imported'] = [];
      const skipped: ImportResult['skipped'] = [];
      for (const pv of chosen) {
        const ds = resolved.discovery.skills.find((s) => s.dir === pv.dir);
        if (!ds) continue;
        const slug = skillSlugFor(ds);
        const status = decideImportStatus(pv.findings, ds.license.spdx);
        const license = ds.license.spdx ?? ds.license.declared ?? null;
        const importOrigin: ImportOrigin = { ...resolved.origin, dir: ds.dir };
        const [prior] = await tx
          .select()
          .from(skills)
          .where(
            and(
              eq(skills.workspaceId, actor.workspaceId),
              eq(skills.namespace, packSlug),
              eq(skills.slug, slug),
            ),
          );
        let skillId: string;
        let version = 1;
        if (prior) {
          if (prior.origin !== 'imported') {
            skipped.push({
              name: pv.name,
              dir: pv.dir,
              reason: 'A non-imported skill already uses this name.',
            });
            continue;
          }
          const [latest] = await tx
            .select()
            .from(skillVersions)
            .where(eq(skillVersions.skillId, prior.id))
            .orderBy(desc(skillVersions.version))
            .limit(1);
          if (latest && latest.contentHash === ds.contentHash) {
            skipped.push({ name: pv.name, dir: pv.dir, reason: 'Already imported with identical content.' });
            continue;
          }
          skillId = prior.id;
          version = (latest?.version ?? 0) + 1;
        } else {
          const [row] = await tx
            .insert(skills)
            .values({
              workspaceId: actor.workspaceId,
              namespace: packSlug,
              slug,
              packId: pack!.id,
              origin: 'imported',
              status,
              trust: 'unreviewed',
            })
            .returning();
          skillId = row!.id;
        }
        const [v] = await tx
          .insert(skillVersions)
          .values(
            versionValues({
              workspaceId: actor.workspaceId,
              skillId,
              version,
              pkg: ds.pkg,
              state: 'published',
              findings: pv.findings,
              license,
              sourceUrl: resolved.sourceUrl,
              sourceRef: resolved.sourceRef,
              origin: 'imported',
              importOrigin,
            }),
          )
          .returning();
        // New content always returns to review: a changed skill is never silently enabled.
        await tx
          .update(skills)
          .set({ currentVersionId: v!.id, status, updatedAt: new Date() })
          .where(eq(skills.id, skillId));
        imported.push({
          skillId,
          versionId: v!.id,
          name: pv.name,
          dir: pv.dir,
          version,
          status,
          findings: countFindings(pv.findings),
        });
      }
      await refreshPack(tx, pack!.id);
      await audit(tx, actor, 'skills.import', { type: 'skill_pack', id: pack!.id }, 'ok', {
        origin: resolved.origin,
        imported: imported.length,
        skipped: skipped.length,
        quarantined: imported.filter((i) => i.status === 'quarantined').length,
      });
      return {
        packId: pack!.id,
        packSlug,
        origin: resolved.origin,
        imported,
        skipped,
      } satisfies ImportResult;
    });
    return result;
  }

  // ───── reads ─────

  async function listImpl(actor: Actor, filter: SkillListFilter = {}): Promise<SkillListItem[]> {
    await ensureBuiltins(actor.workspaceId);
    const rows = await db
      .select({
        skill: skills,
        pack: { id: skillPacks.id, name: skillPacks.name, slug: skillPacks.slug },
        v: {
          id: skillVersions.id,
          version: skillVersions.version,
          contentHash: skillVersions.contentHash,
          name: skillVersions.name,
          description: skillVersions.description,
          license: skillVersions.license,
          requestedTools: skillVersions.requestedTools,
          grantedPermissions: skillVersions.grantedPermissions,
          sourceUrl: skillVersions.sourceUrl,
          sourceRef: skillVersions.sourceRef,
          auditFindings: skillVersions.auditFindings,
          host: skillVersions.host,
          createdAt: skillVersions.createdAt,
        },
      })
      .from(skills)
      .leftJoin(skillPacks, eq(skillPacks.id, skills.packId))
      .leftJoin(skillVersions, eq(skillVersions.id, skills.currentVersionId))
      .where(
        and(
          eq(skills.workspaceId, actor.workspaceId),
          filter.status ? eq(skills.status, filter.status) : undefined,
          filter.origin ? eq(skills.origin, filter.origin) : undefined,
          filter.packId && UUID.test(filter.packId) ? eq(skills.packId, filter.packId) : undefined,
        ),
      );
    if (filter.packId && !UUID.test(filter.packId)) return [];
    const all = await db
      .select({ skillId: skillVersions.skillId, host: skillVersions.host })
      .from(skillVersions)
      .where(eq(skillVersions.workspaceId, actor.workspaceId));
    const counts = new Map<string, { n: number; draft: boolean }>();
    for (const r of all) {
      const c = counts.get(r.skillId) ?? { n: 0, draft: false };
      c.n++;
      if (readHost(r.host).state === 'draft') c.draft = true;
      counts.set(r.skillId, c);
    }
    const bindingRows = await db
      .select({ skillId: skillBindings.skillId })
      .from(skillBindings)
      .where(eq(skillBindings.workspaceId, actor.workspaceId));
    const bindingCounts = new Map<string, number>();
    for (const b of bindingRows) bindingCounts.set(b.skillId, (bindingCounts.get(b.skillId) ?? 0) + 1);

    const q = filter.q?.trim().toLowerCase();
    const items: SkillListItem[] = [];
    for (const r of rows) {
      const v = r.v?.id ? r.v : null;
      const name = v?.name ?? r.skill.slug;
      if (q && !`${r.skill.slug} ${name} ${v?.description ?? ''}`.toLowerCase().includes(q)) continue;
      const c = counts.get(r.skill.id) ?? { n: 0, draft: false };
      items.push({
        id: r.skill.id,
        namespace: r.skill.namespace,
        slug: r.skill.slug,
        origin: r.skill.origin,
        status: r.skill.status,
        trust: r.skill.trust,
        mandatory: v ? isMandatory(r.skill, readHost(v.host)) : false,
        pack: r.pack?.id ? r.pack : null,
        version: v ? summaryOf(v) : null,
        versionCount: c.n,
        hasDraft: c.draft,
        bindingCount: bindingCounts.get(r.skill.id) ?? 0,
        updatedAt: r.skill.updatedAt,
      });
    }
    return items.sort((a, b) =>
      a.origin === b.origin
        ? a.slug < b.slug
          ? -1
          : 1
        : a.origin === 'builtin'
          ? -1
          : b.origin === 'builtin'
            ? 1
            : a.origin < b.origin
              ? -1
              : 1,
    );
  }

  async function listPacksImpl(actor: Actor): Promise<PackView[]> {
    await ensureBuiltins(actor.workspaceId);
    const packs = await db.select().from(skillPacks).where(eq(skillPacks.workspaceId, actor.workspaceId));
    const rows = await db
      .select({ packId: skills.packId, status: skills.status })
      .from(skills)
      .where(eq(skills.workspaceId, actor.workspaceId));
    return packs
      .map((p: PackRow): PackView => {
        const counts = { enabled: 0, disabled: 0, quarantined: 0, archived: 0, total: 0 };
        for (const r of rows) {
          if (r.packId !== p.id) continue;
          counts[r.status]++;
          counts.total++;
        }
        return {
          id: p.id,
          slug: p.slug,
          name: p.name,
          origin: p.origin,
          sourceUrl: p.sourceUrl,
          sourceRef: p.sourceRef,
          license: p.license,
          enabled: p.enabled,
          counts,
          createdAt: p.createdAt,
        };
      })
      .sort((a, b) => (a.origin === b.origin ? (a.name < b.name ? -1 : 1) : a.origin === 'builtin' ? -1 : 1));
  }

  async function bindingViews(
    actor: Actor,
    filter: { skillId?: string; scopeType?: BindingScopeType; scopeId?: string },
  ) {
    const rows = await db
      .select({ b: skillBindings, name: skills.slug })
      .from(skillBindings)
      .innerJoin(skills, eq(skills.id, skillBindings.skillId))
      .where(
        and(
          eq(skillBindings.workspaceId, actor.workspaceId),
          filter.skillId ? eq(skillBindings.skillId, filter.skillId) : undefined,
          filter.scopeType ? eq(skillBindings.scopeType, filter.scopeType) : undefined,
          filter.scopeId ? eq(skillBindings.scopeId, filter.scopeId) : undefined,
        ),
      );
    return rows
      .map(
        ({ b, name }): BindingView => ({
          id: b.id,
          skillId: b.skillId,
          skillName: name,
          scopeType: b.scopeType,
          scopeId: b.scopeId,
          mode: b.mode as BindingModeInput,
          priority: b.priority,
          pinnedVersionId: b.pinnedVersionId,
          enabled: b.enabled,
        }),
      )
      .sort((a, b) => (a.scopeType === b.scopeType ? 0 : a.scopeType < b.scopeType ? -1 : 1));
  }

  async function getImpl(actor: Actor, id: string) {
    await ensureBuiltins(actor.workspaceId);
    const skill = await loadSkill(db, actor, id);
    const versions = await loadVersions(db, skill.id);
    const current = versions.find((v) => v.id === skill.currentVersionId) ?? null;
    const draft = versions.find((v) => readHost(v.host).state === 'draft') ?? null;
    const shown = draft ?? current;
    const [pack] = skill.packId
      ? await db.select().from(skillPacks).where(eq(skillPacks.id, skill.packId))
      : [];
    const published = versions.filter((v) => readHost(v.host).state === 'published');
    const requested = (shown?.requestedTools ?? []).filter(isHostPermission);
    const granted = (shown?.grantedPermissions ?? []).filter(isHostPermission);
    const eff = effectivePermissions(requested, granted);
    return {
      id: skill.id,
      namespace: skill.namespace,
      slug: skill.slug,
      origin: skill.origin,
      status: skill.status as SkillStatus,
      trust: skill.trust,
      mandatory: current ? isMandatory(skill, readHost(current.host)) : false,
      pinned: isPinnedSkill(skill, published),
      forkedFromVersionId: skill.forkedFromVersionId,
      pack: pack
        ? {
            id: pack.id,
            name: pack.name,
            slug: pack.slug,
            license: pack.license,
            sourceUrl: pack.sourceUrl,
            sourceRef: pack.sourceRef,
          }
        : null,
      current: current ? viewOf(current) : null,
      draft: draft ? viewOf(draft) : null,
      versions: versions.map(summaryOf),
      validation: shown ? validateSkill(pkgFromVersion(shown, skill.slug)) : null,
      /** Text of the shown (draft, else current) version, for the editor and viewer. */
      source: shown
        ? {
            versionId: shown.id,
            skillMd:
              ((shown.files ?? []) as StoredFile[]).find((f) => f.path === 'SKILL.md')?.content ?? null,
            references: ((shown.files ?? []) as StoredFile[])
              .filter((f) => f.kind === 'reference' && f.content !== undefined)
              .map((f) => ({ path: f.path, text: f.content as string })),
            scripts: ((shown.files ?? []) as StoredFile[])
              .filter((f) => f.kind === 'script')
              .map((f) => f.path),
          }
        : null,
      permissions: { requested, granted, effective: eff.effective, denied: eff.denied },
      bindings: await bindingViews(actor, { skillId: skill.id }),
      updatedAt: skill.updatedAt,
    };
  }

  // ───── status changes ─────

  async function setStatus(actor: Actor, id: string, next: 'enabled' | 'disabled') {
    requireUserOrScope(actor, 'approve');
    const skill = await loadSkill(db, actor, id);
    if (skill.status === 'archived') throw new DomainError('conflict', 'This skill is archived.');
    const cur = await currentVersionOf(db, skill);
    if (next === 'enabled') {
      if (!cur) throw new DomainError('conflict', 'Publish a version before enabling this skill.');
      const findings = (cur.auditFindings ?? []) as AuditFinding[];
      const blocks = findings.filter((f) => f.severity === 'block');
      if (skill.trust !== 'host' && blocks.length > 0)
        throw new DomainError(
          'policy_blocked',
          `Cannot enable: ${blocks.length} blocking policy finding${blocks.length === 1 ? '' : 's'} (${blocks[0]?.message ?? ''}). Fork the skill and fix the instructions instead.`,
          blocks,
        );
      if (skill.status === 'quarantined')
        throw new DomainError(
          'conflict',
          'This skill is in quarantine. Review its findings and license, then acknowledge them before enabling.',
        );
    } else {
      await requireMandatoryFree(db, skill, 'disabled');
      if (skill.status === 'quarantined') return { id: skill.id, status: skill.status as SkillStatus };
    }
    await db.update(skills).set({ status: next, updatedAt: new Date() }).where(eq(skills.id, skill.id));
    await refreshPack(db, skill.packId);
    await audit(
      db,
      actor,
      next === 'enabled' ? 'skills.enable' : 'skills.disable',
      { type: 'skill', id: skill.id },
      'ok',
      {
        versionId: skill.currentVersionId,
      },
    );
    return { id: skill.id, status: next as SkillStatus };
  }

  // ───── custom skills ─────

  function buildCustomPackage(
    markdown: string,
    refs: ReadonlyArray<{ path: string; text: string }> | undefined,
    carry: StoredFile[],
  ): SkillPackage {
    if (utf8Size(markdown) > MAX_SKILL_MARKDOWN_BYTES)
      throw new DomainError('payload_too_large', 'SKILL.md can be at most 128 KiB.');
    const files: TreeFile[] = [{ path: 'SKILL.md', data: enc.encode(markdown) }];
    const refFiles = validateReferences(refs);
    if (refs) {
      // Replace references/ wholesale; keep any other text files carried over from the base version.
      for (const f of carry)
        if (f.path !== 'SKILL.md' && !f.path.startsWith('references/') && f.content !== undefined)
          files.push({ path: f.path, data: enc.encode(f.content) });
      files.push(...refFiles);
    } else {
      for (const f of carry)
        if (f.path !== 'SKILL.md' && f.content !== undefined)
          files.push({ path: f.path, data: enc.encode(f.content) });
    }
    const probe = loadSkillFromMarkdown(markdown);
    return buildSkillPackage(probe.pkg.manifest.name, files);
  }

  function assertCustomName(pkg: SkillPackage, expectedSlug?: string) {
    const name = pkg.manifest.name;
    if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64)
      throw new DomainError(
        'validation_failed',
        'The frontmatter needs a name of lowercase letters, digits and single hyphens (max 64 characters).',
        pkg.parseErrors.map((message) => ({ message })),
      );
    if (expectedSlug && name !== expectedSlug)
      throw new DomainError(
        'validation_failed',
        `The skill name cannot change (it is "${expectedSlug}"). Fork the skill to create one with a different name.`,
      );
  }

  async function createCustomImpl(
    actor: Actor,
    input: { markdown: string; references?: Array<{ path: string; text: string }> },
    extra: { forkedFromVersionId?: string; carry?: StoredFile[] } = {},
  ) {
    requireWriteOrScope(actor, 'skills:write');
    const pkg = buildCustomPackage(
      input.markdown,
      input.references ?? (extra.carry ? undefined : []),
      extra.carry ?? [],
    );
    assertCustomName(pkg);
    const slug = pkg.manifest.name;
    return db.transaction(async (tx) => {
      const [dup] = await tx
        .select({ id: skills.id })
        .from(skills)
        .where(
          and(
            eq(skills.workspaceId, actor.workspaceId),
            eq(skills.namespace, 'local'),
            eq(skills.slug, slug),
          ),
        );
      if (dup) throw new DomainError('conflict', `A local skill named "${slug}" already exists.`);
      const [row] = await tx
        .insert(skills)
        .values({
          workspaceId: actor.workspaceId,
          namespace: 'local',
          slug,
          origin: 'user',
          status: 'disabled',
          trust: 'reviewed',
          forkedFromVersionId: extra.forkedFromVersionId ?? null,
        })
        .returning();
      const [v] = await tx
        .insert(skillVersions)
        .values(
          versionValues({
            workspaceId: actor.workspaceId,
            skillId: row!.id,
            version: 1,
            pkg,
            state: 'draft',
            findings: auditSkill(pkg, {
              license: normalizeLicense(pkg.manifest.license) ?? 'LicenseRef-User-Authored',
            }),
            license: normalizeLicense(pkg.manifest.license) ?? 'LicenseRef-User-Authored',
            origin: 'user',
          }),
        )
        .returning();
      await audit(tx, actor, 'skills.create', { type: 'skill', id: row!.id }, 'ok', { slug });
      return { skillId: row!.id, versionId: v!.id, version: 1 };
    });
  }

  // ───── bindings ─────

  async function assertScopeTarget(
    actor: Actor,
    scopeType: BindingScopeType,
    scopeId: string | undefined,
  ): Promise<string> {
    if (scopeType === 'workspace') {
      if (scopeId && scopeId !== actor.workspaceId) throw notFound('Workspace');
      return actor.workspaceId;
    }
    if (!scopeId || !UUID.test(scopeId)) throw notFound('Scope');
    if (scopeType === 'candidate') {
      await loadCandidate(db, actor, scopeId);
    } else if (scopeType === 'profile') {
      const [p] = await db
        .select({ candidateId: careerProfiles.candidateId })
        .from(careerProfiles)
        .where(and(eq(careerProfiles.id, scopeId), eq(careerProfiles.workspaceId, actor.workspaceId)));
      if (!p || !candidateInScope(actor, p.candidateId)) throw notFound('Career profile');
    } else if (scopeType === 'application') {
      const [a] = await db
        .select({ candidateId: applications.candidateId })
        .from(applications)
        .where(and(eq(applications.id, scopeId), eq(applications.workspaceId, actor.workspaceId)));
      if (!a || !candidateInScope(actor, a.candidateId)) throw notFound('Application');
    } else {
      const { workflows } = await import('@resume-studio/db');
      const [w] = await db
        .select({ id: workflows.id })
        .from(workflows)
        .where(and(eq(workflows.id, scopeId), eq(workflows.workspaceId, actor.workspaceId)));
      if (!w) throw notFound('Workflow');
    }
    return scopeId;
  }

  // ───── selection for runs ─────

  async function selectForRunImpl(actor: Actor, ctx: RunSkillContext): Promise<RunSelection> {
    await ensureBuiltins(actor.workspaceId);
    let candidateId: string | undefined;
    if (ctx.candidateId) candidateId = (await loadCandidate(db, actor, ctx.candidateId)).id;
    if (ctx.profileId) {
      if (!candidateId) throw new DomainError('bad_request', 'A career profile needs its candidate.');
      if (!UUID.test(ctx.profileId)) throw notFound('Career profile');
      const [p] = await db
        .select({ id: careerProfiles.id })
        .from(careerProfiles)
        .where(
          and(
            eq(careerProfiles.id, ctx.profileId),
            eq(careerProfiles.workspaceId, actor.workspaceId),
            eq(careerProfiles.candidateId, candidateId),
          ),
        );
      if (!p) throw notFound('Career profile');
    }

    // Workflow step: its skill versions are explicit user choices for this step.
    let workflowId = ctx.workflowId;
    const stepVersionIds: string[] = [];
    const stepRef = ctx.workflowStepId?.includes(':')
      ? {
          versionId: ctx.workflowStepId.split(':')[0] as string,
          nodeId: ctx.workflowStepId.split(':').slice(1).join(':'),
        }
      : ctx.workflowStepId && ctx.workflowVersionId
        ? { versionId: ctx.workflowVersionId, nodeId: ctx.workflowStepId }
        : null;
    if (stepRef && UUID.test(stepRef.versionId)) {
      const [wv] = await db
        .select()
        .from(workflowVersions)
        .where(
          and(
            eq(workflowVersions.id, stepRef.versionId),
            eq(workflowVersions.workspaceId, actor.workspaceId),
          ),
        );
      if (wv) {
        workflowId = wv.workflowId;
        const node = ((wv.nodes ?? []) as WorkflowNode[]).find((n) => n.id === stepRef.nodeId);
        stepVersionIds.push(...(node?.skillVersionIds ?? []));
      }
    }

    const rows = await db
      .select({ skill: skills, v: skillVersions })
      .from(skills)
      .innerJoin(skillVersions, eq(skillVersions.id, skills.currentVersionId))
      .where(and(eq(skills.workspaceId, actor.workspaceId), ne(skills.status, 'archived')));
    const bindingRows = await db
      .select()
      .from(skillBindings)
      .where(and(eq(skillBindings.workspaceId, actor.workspaceId), eq(skillBindings.enabled, true)));

    const stepVersions = stepVersionIds.length
      ? await db
          .select({ id: skillVersions.id, skillId: skillVersions.skillId, host: skillVersions.host })
          .from(skillVersions)
          .where(
            and(inArray(skillVersions.id, stepVersionIds), eq(skillVersions.workspaceId, actor.workspaceId)),
          )
      : [];
    const stepOverride = new Map<string, string>();
    for (const sv of stepVersions)
      if (readHost(sv.host).state === 'published') stepOverride.set(sv.skillId, sv.id);

    const op = ctx.operation;
    const mandatory: string[] = [];
    const candidates = rows.map(({ skill, v }) => {
      const host = readHost(v.host);
      const studioOps = Array.isArray(host.studio.operations) ? (host.studio.operations as unknown[]) : [];
      const bindings = bindingRows
        .filter((b) => b.skillId === skill.id)
        .map((b) => ({
          scopeType: b.scopeType,
          scopeId: b.scopeId ?? actor.workspaceId,
          mode: b.mode as BindingModeInput,
          priority: b.priority,
          ...(b.pinnedVersionId ? { pinnedVersionId: b.pinnedVersionId } : {}),
        }));
      if (skill.status === 'enabled') {
        // Implicit, lowest-priority availability; explicit bindings at the same scope win.
        bindings.push({
          scopeType: 'workspace',
          scopeId: actor.workspaceId,
          mode: skill.origin === 'builtin' && studioOps.includes(op) ? 'include' : 'available',
          priority: -1,
        });
        if (isMandatory(skill, host) && (DRAFT_OPERATIONS.has(op) || studioOps.includes(op)))
          mandatory.push(skill.id);
      }
      const triggers = Array.isArray(host.studio.triggers)
        ? (host.studio.triggers as unknown[]).filter((t): t is string => typeof t === 'string')
        : [];
      return {
        id: skill.id,
        name: v.name,
        description: v.description,
        status: skill.status,
        bindings,
        tags: triggers,
      };
    });
    const selection = selectSkills({
      request: ctx.request,
      intent: op.replace(/_/g, ' '),
      candidates,
      context: {
        workspaceId: actor.workspaceId,
        ...(candidateId ? { candidateId } : {}),
        ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
        ...(ctx.applicationId ? { applicationId: ctx.applicationId } : {}),
        ...(workflowId ? { workflowId } : {}),
      },
      mandatory,
      forceInclude: [...stepOverride.keys()],
    });

    const byId = new Map(rows.map((r) => [r.skill.id, r]));
    const wantedVersionIds = new Map<string, string>();
    for (const s of selection.selected) {
      const row = byId.get(s.id);
      if (!row) continue;
      wantedVersionIds.set(
        s.id,
        stepOverride.get(s.id) ?? s.versionId ?? row.skill.currentVersionId ?? row.v.id,
      );
    }
    const versionRows = wantedVersionIds.size
      ? await db
          .select()
          .from(skillVersions)
          .where(
            and(
              inArray(skillVersions.id, [...wantedVersionIds.values()]),
              eq(skillVersions.workspaceId, actor.workspaceId),
            ),
          )
      : [];
    const out: RunSkill[] = [];
    const selected: RunSelection['selected'] = [];
    const excluded: RunSelection['excluded'] = selection.excluded.map((e) => ({
      skillId: e.id,
      reason: e.reason,
    }));
    for (const s of selection.selected) {
      const row = byId.get(s.id);
      if (!row) continue;
      let vr = versionRows.find((x) => x.id === wantedVersionIds.get(s.id));
      const reasons = [...s.reasons];
      // A pinned version must belong to this skill and be published; otherwise fall back to the current one.
      if (!vr || vr.skillId !== s.id || readHost(vr.host).state !== 'published') {
        vr = row.v;
        reasons.push('Pinned version unavailable; using the current published version.');
      }
      const refs = ((vr.files ?? []) as StoredFile[])
        .filter((f) => f.kind === 'reference' && f.content !== undefined)
        .slice(0, 12)
        .map((f) => ({ path: f.path, text: f.content as string }));
      out.push({
        skillId: s.id,
        versionId: vr.id,
        name: vr.name,
        instructions: vr.instructions,
        ...(refs.length > 0 ? { references: refs } : {}),
        permissions: vr.grantedPermissions.filter((p) => p !== 'script:execute'),
      });
      selected.push({ skillId: s.id, versionId: vr.id, via: s.via, reasons });
    }
    await audit(db, actor, 'skills.select', { type: 'run_context', id: candidateId }, 'ok', {
      operation: op,
      candidateId: candidateId ?? null,
      profileId: ctx.profileId ?? null,
      workflowStepId: ctx.workflowStepId ?? null,
      requestChars: ctx.request.length,
      selected: selected.map((s) => ({ skillId: s.skillId, versionId: s.versionId, via: s.via })),
      excluded: excluded.length,
    });
    return { skills: out, selected, excluded };
  }

  // ───── public API ─────

  return {
    registerBuiltins,
    list: listImpl,
    listPacks: listPacksImpl,
    get: getImpl,

    async listVersions(actor: Actor, skillId: string) {
      const skill = await loadSkill(db, actor, skillId);
      return (await loadVersions(db, skill.id)).map(summaryOf);
    },

    async getVersion(actor: Actor, skillId: string, versionId: string): Promise<SkillVersionView> {
      const skill = await loadSkill(db, actor, skillId);
      return viewOf(await loadVersion(db, actor, skill.id, versionId));
    },

    async diffVersions(actor: Actor, skillId: string, fromId: string, toId: string) {
      const skill = await loadSkill(db, actor, skillId);
      const [from, to] = await Promise.all([
        loadVersion(db, actor, skill.id, fromId),
        loadVersion(db, actor, skill.id, toId),
      ]);
      return diffRows(from, to);
    },

    /**
     * Everything the user should see before switching a skill to another version: SKILL.md and file-level diff,
     * license and permission changes, audit and test status, and the workflow versions that reference the current
     * version (they stay pinned to it; nothing is updated automatically).
     */
    async updatePreview(actor: Actor, skillId: string, versionId: string) {
      const skill = await loadSkill(db, actor, skillId);
      const target = await loadVersion(db, actor, skill.id, versionId);
      const current = await currentVersionOf(db, skill);
      const findings = (target.auditFindings ?? []) as AuditFinding[];
      const blocking = findings.filter((f) => f.severity === 'block');
      const published = readHost(target.host).state === 'published';
      const pinnedWorkflows = current
        ? await db
            .select({ id: workflowVersions.id })
            .from(workflowVersions)
            .where(
              and(
                eq(workflowVersions.workspaceId, actor.workspaceId),
                sql`${workflowVersions.nodes}::text like ${`%${current.id}%`}`,
              ),
            )
        : [];
      const test = (target.testResults ?? null) as { passed?: boolean; ranAt?: string } | null;
      return {
        skillId: skill.id,
        current: current ? { id: current.id, version: current.version } : null,
        target: { id: target.id, version: target.version, state: published ? 'published' : 'draft' },
        isCurrent: current?.id === target.id,
        diff: current && current.id !== target.id ? diffRows(current, target) : null,
        findingCounts: countFindings(findings),
        blocking: blocking.map((f) => ({ code: f.code, message: f.message })).slice(0, 10),
        newPermissions: current
          ? target.requestedTools.filter((p) => !current.requestedTools.includes(p))
          : target.requestedTools,
        test: test ? { passed: test.passed === true, ranAt: test.ranAt ?? null } : null,
        workflowsPinnedToCurrent: pinnedWorkflows.length,
        canPin: published && blocking.length === 0 && skill.status !== 'quarantined',
        reasonsCannotPin: [
          ...(published ? [] : ['This version is a draft: publish it first.']),
          ...(blocking.length ? [`${blocking.length} blocking audit finding(s).`] : []),
          ...(skill.status === 'quarantined' ? ['The skill is quarantined.'] : []),
        ],
        scriptsEnabled: false as const,
      };
    },

    /** Audit summary of one pack at its pinned source ref, from the stored audit of each skill's current version. */
    async packAudit(actor: Actor, packId: string) {
      const packs = await listPacksImpl(actor);
      const pack = packs.find((p) => p.id === packId);
      if (!pack) throw notFound('Pack');
      const rows = await db
        .select({ skill: skills, v: skillVersions })
        .from(skills)
        .leftJoin(skillVersions, eq(skillVersions.id, skills.currentVersionId))
        .where(and(eq(skills.workspaceId, actor.workspaceId), eq(skills.packId, pack.id)));
      const items = rows
        .map(({ skill, v }) => {
          const all = (v?.auditFindings ?? []) as AuditFinding[];
          return {
            skillId: skill.id,
            name: v?.name ?? skill.slug,
            status: skill.status,
            license: v?.license ?? null,
            requestedTools: v?.requestedTools ?? [],
            hasScripts: ((v?.files ?? []) as StoredFile[]).some((f) => f.kind === 'script'),
            findingCounts: countFindings(all),
            topFindings: all
              .filter((f) => f.severity !== 'info')
              .slice(0, 5)
              .map((f) => ({ severity: f.severity, code: f.code, message: f.message })),
          };
        })
        .sort((a, b) => (a.name < b.name ? -1 : 1));
      const curated = CURATED_DEFS.find((d) => pack.sourceUrl === d.url);
      return {
        pack,
        pinnedRef: pack.sourceRef,
        curated: curated ? { id: curated.id, ref: curated.ref, license: curated.license } : null,
        skills: items,
        totals: {
          skills: items.length,
          withBlockingFindings: items.filter((i) => i.findingCounts.block > 0).length,
          withScripts: items.filter((i) => i.hasScripts).length,
        },
        scriptsEnabled: false as const,
      };
    },

    /**
     * Stores an AI-generated skill as a local DRAFT (status disabled, version state draft). The result is only a
     * proposal: it is never published, enabled or bound here, and scripts are recorded as text proposals only.
     */
    async createFromGenerated(actor: Actor, gen: SkillGenerateOutput) {
      requireWrite(actor);
      const allowed = gen.requestedPermissions.filter((p) => isHostPermission(p) && p !== 'script:execute');
      const references = gen.references.map((r) => ({ path: r.path, text: r.content }));
      if (gen.scriptProposals.length > 0) {
        references.push({
          path: 'references/proposed-scripts.md',
          text: [
            '# Proposed scripts (not included, not executable)',
            '',
            'The skill author asked for the scripts below. Script execution is disabled in this release; they are listed for human review only.',
            '',
            ...gen.scriptProposals.map((sp) => `- ${sp.name}: ${sp.purpose}`),
            '',
          ].join('\n'),
        });
      }
      const cases = gen.testCases.map((t, i) => ({
        id: `case-${i + 1}`,
        description: t.input.slice(0, 120),
        input: { request: t.input },
        expect: { behavior: t.expectation },
      }));
      const carry: StoredFile[] = cases.length
        ? [
            {
              path: 'tests/cases.json',
              sha256: '',
              size: 0,
              kind: 'other',
              content: JSON.stringify(cases, null, 2),
            },
          ]
        : [];
      for (let attempt = 0; attempt < 6; attempt++) {
        const name = attempt === 0 ? gen.name : `${gen.name.slice(0, 60)}-${attempt + 1}`;
        const markdown = buildSkillMarkdown(
          {
            name,
            description: gen.description,
            ...(allowed.length ? { allowedTools: allowed } : {}),
            metadata: { 'generated-by': 'skill-builder', status: 'ai-draft-needs-human-review' },
          },
          gen.body,
        );
        try {
          const res = await createCustomImpl(actor, { markdown, references }, { carry });
          await audit(db, actor, 'skills.generate_draft', { type: 'skill', id: res.skillId }, 'ok', {
            name,
            references: references.length,
            cases: cases.length,
            scriptProposals: gen.scriptProposals.length,
          });
          return { ...res, name };
        } catch (e) {
          if (e instanceof DomainError && e.code === 'conflict' && /already exists/.test(e.message)) continue;
          throw e;
        }
      }
      throw new DomainError('conflict', 'Could not find a free name for the generated skill.');
    },

    async curatedCatalog(): Promise<CuratedPack[]> {
      return CURATED_DEFS.map((d) => ({
        id: d.id,
        name: d.name,
        url: d.url,
        ref: d.ref,
        license: d.license,
        description: d.description,
        available: locateCurated(d, options.curatedRoots?.[d.id]) !== null,
      }));
    },

    previewImport: previewImportImpl,
    importSkills: importSkillsImpl,

    enable: (actor: Actor, id: string) => setStatus(actor, id, 'enabled'),
    disable: (actor: Actor, id: string) => setStatus(actor, id, 'disabled'),

    /** Records that a human reviewed non-blocking findings (e.g. an unknown license); never lifts block findings. */
    async acknowledge(actor: Actor, id: string) {
      requireUserOrScope(actor, 'approve');
      const skill = await loadSkill(db, actor, id);
      const cur = await currentVersionOf(db, skill);
      if (!cur || skill.status !== 'quarantined')
        throw new DomainError('conflict', 'Only quarantined skills need acknowledgement.');
      const findings = (cur.auditFindings ?? []) as AuditFinding[];
      const blocks = findings.filter((f) => f.severity === 'block');
      if (blocks.length > 0)
        throw new DomainError(
          'policy_blocked',
          'Blocking policy findings cannot be acknowledged. Fork the skill and fix the instructions.',
          blocks,
        );
      const host = readHost(cur.host);
      host.review = {
        acknowledgedAt: new Date().toISOString(),
        acknowledgedBy: actor.id,
        codes: [...new Set(findings.map((f) => f.code))],
      };
      await db.transaction(async (tx) => {
        await tx.update(skillVersions).set({ host }).where(eq(skillVersions.id, cur.id));
        await tx
          .update(skills)
          .set({ status: 'disabled', updatedAt: new Date() })
          .where(eq(skills.id, skill.id));
        await audit(tx, actor, 'skills.acknowledge', { type: 'skill', id: skill.id }, 'ok', {
          versionId: cur.id,
        });
      });
      return { id: skill.id, status: 'disabled' as SkillStatus };
    },

    async archive(actor: Actor, id: string) {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, id);
      await requireMandatoryFree(db, skill, 'archived');
      await db
        .update(skills)
        .set({ status: 'archived', updatedAt: new Date() })
        .where(eq(skills.id, skill.id));
      await refreshPack(db, skill.packId);
      await audit(db, actor, 'skills.archive', { type: 'skill', id: skill.id });
      return { id: skill.id, status: 'archived' as SkillStatus };
    },

    async setPackEnabled(actor: Actor, packId: string, enabled: boolean) {
      requireUserOrScope(actor, 'approve');
      if (!UUID.test(packId)) throw notFound('Pack');
      const [pack] = await db
        .select()
        .from(skillPacks)
        .where(and(eq(skillPacks.id, packId), eq(skillPacks.workspaceId, actor.workspaceId)));
      if (!pack) throw notFound('Pack');
      const members = await db
        .select({ skill: skills, v: skillVersions })
        .from(skills)
        .leftJoin(skillVersions, eq(skillVersions.id, skills.currentVersionId))
        .where(eq(skills.packId, pack.id));
      const changed: string[] = [];
      const skipped: Array<{ id: string; slug: string; reason: string }> = [];
      await db.transaction(async (tx) => {
        for (const { skill, v } of members) {
          if (skill.status === 'archived') continue;
          if (enabled) {
            if (skill.status === 'enabled') continue;
            const blocks = ((v?.auditFindings ?? []) as AuditFinding[]).filter((f) => f.severity === 'block');
            if (skill.status === 'quarantined' || !v || (skill.trust !== 'host' && blocks.length > 0)) {
              skipped.push({
                id: skill.id,
                slug: skill.slug,
                reason: 'Quarantined: review required before it can be enabled.',
              });
              continue;
            }
            await tx
              .update(skills)
              .set({ status: 'enabled', updatedAt: new Date() })
              .where(eq(skills.id, skill.id));
            changed.push(skill.id);
          } else {
            if (skill.status !== 'enabled') continue;
            if (v && isMandatory(skill, readHost(v.host))) {
              skipped.push({
                id: skill.id,
                slug: skill.slug,
                reason: 'Mandatory policy gate stays enabled.',
              });
              continue;
            }
            await tx
              .update(skills)
              .set({ status: 'disabled', updatedAt: new Date() })
              .where(eq(skills.id, skill.id));
            changed.push(skill.id);
          }
        }
        await refreshPack(tx, pack.id);
        await audit(
          tx,
          actor,
          enabled ? 'skills.pack_enable' : 'skills.pack_disable',
          { type: 'skill_pack', id: pack.id },
          'ok',
          {
            changed: changed.length,
            skipped: skipped.length,
          },
        );
      });
      return { packId: pack.id, enabled, changed, skipped };
    },

    async pinVersion(actor: Actor, skillId: string, versionId: string) {
      requireUserOrScope(actor, 'approve');
      const skill = await loadSkill(db, actor, skillId);
      const v = await loadVersion(db, actor, skill.id, versionId);
      if (readHost(v.host).state !== 'published')
        throw new DomainError('conflict', 'Only published versions can be pinned.');
      await db
        .update(skills)
        .set({ currentVersionId: v.id, updatedAt: new Date() })
        .where(eq(skills.id, skill.id));
      await audit(db, actor, 'skills.pin_version', { type: 'skill', id: skill.id }, 'ok', {
        versionId: v.id,
        version: v.version,
      });
      return { skillId: skill.id, versionId: v.id, version: v.version };
    },

    /** Narrow the permissions granted to a version (never beyond what it requested or the read-only default). */
    async setGrants(actor: Actor, skillId: string, versionId: string, granted: string[]) {
      requireUserOrScope(actor, 'approve');
      const skill = await loadSkill(db, actor, skillId);
      if (skill.origin === 'builtin')
        throw new DomainError('forbidden', 'Built-in skill permissions are managed by the host.');
      const v = await loadVersion(db, actor, skill.id, versionId);
      const allowed = new Set<string>([...v.requestedTools, ...DEFAULT_IMPORTED_GRANTS]);
      for (const p of granted) {
        if (!isHostPermission(p) || p === 'script:execute' || !allowed.has(p))
          throw new DomainError('validation_failed', `Permission "${p}" cannot be granted to this skill.`);
      }
      await db
        .update(skillVersions)
        .set({ grantedPermissions: [...new Set(granted)] })
        .where(eq(skillVersions.id, v.id));
      await audit(db, actor, 'skills.set_grants', { type: 'skill', id: skill.id }, 'ok', {
        versionId: v.id,
        granted,
      });
      return { versionId: v.id, grantedPermissions: [...new Set(granted)] };
    },

    // ───── custom skills ─────

    createCustom: (
      actor: Actor,
      input: { markdown: string; references?: Array<{ path: string; text: string }> },
    ) => createCustomImpl(actor, input),

    async saveDraft(
      actor: Actor,
      skillId: string,
      input: { markdown: string; references?: Array<{ path: string; text: string }> },
    ) {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, skillId);
      if (skill.origin !== 'user')
        throw new DomainError(
          'conflict',
          'Imported and built-in skills are read-only. Fork the skill to edit a local copy.',
        );
      if (skill.status === 'archived') throw new DomainError('conflict', 'This skill is archived.');
      return db.transaction(async (tx) => {
        const versions = await loadVersions(tx, skill.id);
        const draft = versions.find((v) => readHost(v.host).state === 'draft');
        const current =
          versions.find((v) => v.id === skill.currentVersionId) ??
          versions.find((v) => readHost(v.host).state === 'published');
        const base = draft ?? current;
        const pkg = buildCustomPackage(input.markdown, input.references, (base?.files ?? []) as StoredFile[]);
        assertCustomName(pkg, skill.slug);
        const hash = hashPackage(pkg);
        if (!draft && current && current.contentHash === hash)
          throw new DomainError('conflict', 'There are no changes compared with the published version.');
        const license = normalizeLicense(pkg.manifest.license) ?? 'LicenseRef-User-Authored';
        const findings = auditSkill(pkg, { license });
        if (draft) {
          const values = versionValues({
            workspaceId: actor.workspaceId,
            skillId: skill.id,
            version: draft.version,
            pkg,
            state: 'draft',
            findings,
            license,
            origin: 'user',
          });
          await tx
            .update(skillVersions)
            .set({ ...values, testResults: null })
            .where(eq(skillVersions.id, draft.id));
          return { versionId: draft.id, version: draft.version, contentHash: hash };
        }
        const next = (versions[0]?.version ?? 0) + 1;
        const [v] = await tx
          .insert(skillVersions)
          .values(
            versionValues({
              workspaceId: actor.workspaceId,
              skillId: skill.id,
              version: next,
              pkg,
              state: 'draft',
              findings,
              license,
              origin: 'user',
            }),
          )
          .returning();
        await audit(tx, actor, 'skills.save_draft', { type: 'skill', id: skill.id }, 'ok', { version: next });
        return { versionId: v!.id, version: next, contentHash: hash };
      });
    },

    async publish(actor: Actor, skillId: string) {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, skillId);
      if (skill.origin !== 'user')
        throw new DomainError('conflict', 'Only local skills have drafts to publish.');
      return db.transaction(async (tx) => {
        const versions = await loadVersions(tx, skill.id);
        const draft = versions.find((v) => readHost(v.host).state === 'draft');
        if (!draft) throw new DomainError('conflict', 'There is no draft to publish.');
        const pkg = pkgFromVersion(draft, skill.slug);
        const validation = validateSkill(pkg);
        if (!validation.valid)
          throw new DomainError('validation_failed', 'The skill has validation errors.', validation.errors);
        const license = normalizeLicense(pkg.manifest.license) ?? 'LicenseRef-User-Authored';
        const findings = auditSkill(pkg, { license });
        const blocks = findings.filter((f) => f.severity === 'block');
        if (blocks.length > 0)
          throw new DomainError(
            'policy_blocked',
            `Publishing is blocked by ${blocks.length} policy finding${blocks.length === 1 ? '' : 's'}: ${blocks[0]?.message ?? ''}`,
            blocks,
          );
        const published = versions.filter((v) => readHost(v.host).state === 'published');
        const pinned = isPinnedSkill(skill, published);
        const host = readHost(draft.host);
        host.state = 'published';
        await tx
          .update(skillVersions)
          .set({ host, auditFindings: findings, license, createdAt: new Date() })
          .where(eq(skillVersions.id, draft.id));
        if (!pinned)
          await tx
            .update(skills)
            .set({ currentVersionId: draft.id, updatedAt: new Date() })
            .where(eq(skills.id, skill.id));
        await audit(tx, actor, 'skills.publish', { type: 'skill', id: skill.id }, 'ok', {
          versionId: draft.id,
          version: draft.version,
          contentHash: draft.contentHash,
        });
        return { versionId: draft.id, version: draft.version, current: !pinned };
      });
    },

    /** Forks any skill into an editable local copy with attribution to the source version. */
    async fork(actor: Actor, skillId: string) {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, skillId);
      const src = (await currentVersionOf(db, skill)) ?? (await loadVersions(db, skill.id))[0];
      if (!src) throw new DomainError('conflict', 'This skill has no version to fork.');
      const fm = (src.frontmatter ?? {}) as Record<string, unknown>;
      const manifest = manifestFromFrontmatter(fm);
      const baseSlug = `${skill.slug}-fork`.slice(0, 60);
      let slug = baseSlug;
      for (let n = 2; n < 50; n++) {
        const [dup] = await db
          .select({ id: skills.id })
          .from(skills)
          .where(
            and(
              eq(skills.workspaceId, actor.workspaceId),
              eq(skills.namespace, 'local'),
              eq(skills.slug, slug),
            ),
          );
        if (!dup) break;
        slug = `${baseSlug}-${n}`;
      }
      const markdown = buildSkillMarkdown(
        {
          name: slug,
          description: manifest.description,
          ...(src.license && src.license !== 'LicenseRef-User-Authored' ? { license: src.license } : {}),
          ...(manifest.compatibility ? { compatibility: manifest.compatibility } : {}),
          ...(manifest.allowedTools?.length ? { allowedTools: manifest.allowedTools } : {}),
          metadata: {
            ...(manifest.metadata ?? {}),
            'forked-from': `${skill.namespace}/${skill.slug}@v${src.version}`,
            'forked-from-hash': src.contentHash.slice(0, 16),
          },
        },
        src.instructions,
      );
      const carry = ((src.files ?? []) as StoredFile[]).filter(
        (f) => f.path !== 'SKILL.md' && f.kind !== 'script' && f.content !== undefined,
      );
      const res = await createCustomImpl(actor, { markdown }, { forkedFromVersionId: src.id, carry });
      await audit(db, actor, 'skills.fork', { type: 'skill', id: res.skillId }, 'ok', {
        from: skill.id,
        fromVersionId: src.id,
      });
      return res;
    },

    // ───── tests ─────

    async test(
      actor: Actor,
      skillId: string,
      input: { versionId?: string; request?: string; operation?: string },
    ): Promise<SkillTestResult> {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, skillId);
      const versions = await loadVersions(db, skill.id);
      const row = input.versionId
        ? await loadVersion(db, actor, skill.id, input.versionId)
        : (versions.find((v) => readHost(v.host).state === 'draft') ??
          versions.find((v) => v.id === skill.currentVersionId) ??
          versions[0]);
      if (!row) throw new DomainError('conflict', 'This skill has no version to test.');
      const pkg = pkgFromVersion(row, skill.slug);
      const validation = validateSkill(pkg);
      const findings = auditSkill(pkg, { license: row.license });
      const blocking = findings.filter((f) => f.severity === 'block').length;

      // tests/cases.json shape: [{ id, description, input: {}, expect: {} }]
      const casesFile = pkg.files.find((f) => f.path === 'tests/cases.json');
      let cases: SkillTestResult['cases'] = { present: false };
      let parsedCases: unknown[] = [];
      if (casesFile) {
        const issues: string[] = [];
        try {
          const data: unknown = JSON.parse(casesFile.text ?? 'null');
          if (!Array.isArray(data)) issues.push('tests/cases.json must be a JSON array.');
          else {
            parsedCases = data;
            const ids = new Set<string>();
            for (const [i, c] of data.entries()) {
              const o = c as Record<string, unknown> | null;
              if (!o || typeof o !== 'object') {
                issues.push(`Case ${i + 1} must be an object.`);
                continue;
              }
              if (typeof o.id !== 'string' || !o.id) issues.push(`Case ${i + 1} needs a string id.`);
              else if (ids.has(o.id)) issues.push(`Case id "${o.id}" is duplicated.`);
              else ids.add(o.id);
              if (typeof o.description !== 'string') issues.push(`Case ${i + 1} needs a description.`);
              if (!o.input || typeof o.input !== 'object')
                issues.push(`Case ${i + 1} needs an input object.`);
              if (!o.expect || typeof o.expect !== 'object')
                issues.push(`Case ${i + 1} needs an expect object.`);
            }
            if (data.length === 0) issues.push('tests/cases.json has no cases.');
          }
        } catch {
          issues.push('tests/cases.json is not valid JSON.');
        }
        cases = { present: true, valid: issues.length === 0, count: parsedCases.length, issues };
      }

      const requested = row.requestedTools.filter(isHostPermission);
      const granted = row.grantedPermissions.filter(isHostPermission);
      const eff = effectivePermissions(requested, granted);

      const request = (input.request ?? `Use the ${row.name} skill.`).slice(0, 2000);
      const relevance = selectSkills({
        request,
        ...(input.operation ? { intent: input.operation.replace(/_/g, ' ') } : {}),
        candidates: [
          {
            id: skill.id,
            name: row.name,
            description: row.description,
            status: 'enabled',
            bindings: [
              { scopeType: 'workspace', scopeId: actor.workspaceId, mode: 'available', priority: 0 },
            ],
          },
        ],
        context: { workspaceId: actor.workspaceId },
      });
      const picked = relevance.selected[0];

      const refs = ((row.files ?? []) as StoredFile[])
        .filter((f) => f.kind === 'reference' && f.content !== undefined)
        .map((f) => ({ path: f.path, text: f.content as string }));
      const assembled = assembleSkillContext(
        [{ name: row.name, version: `v${row.version}`, instructions: row.instructions, references: refs }],
        { maxTokensApprox: 8000 },
      );

      let ai: SkillTestResult['ai'] = {
        status: 'unavailable',
        summary: 'AI-run evaluation is not configured. Only deterministic checks ran.',
      };
      if (options.aiEvaluation) {
        try {
          ai = await options.aiEvaluation(actor, {
            skill: { id: skill.id, name: row.name, versionId: row.id, version: row.version },
            instructions: row.instructions,
            cases: parsedCases,
            request,
          });
        } catch (e) {
          ai = {
            status: 'unavailable',
            summary: e instanceof Error ? e.message.slice(0, 200) : 'Evaluation failed to run.',
          };
        }
      }
      const passed =
        validation.valid &&
        blocking === 0 &&
        (!cases.present || cases.valid === true) &&
        ai.status !== 'failed';
      const result: SkillTestResult = {
        versionId: row.id,
        version: row.version,
        passed,
        validation: { valid: validation.valid, errors: validation.errors, warnings: validation.warnings },
        audit: { blocking, warnings: findings.filter((f) => f.severity === 'warn').length, findings },
        cases,
        permissions: {
          requested,
          granted,
          effective: eff.effective,
          denied: eff.denied.map((d) => ({ permission: d.permission, reason: d.reason })),
        },
        relevance: {
          selected: Boolean(picked),
          reason: picked?.reason ?? relevance.excluded[0]?.reason ?? 'Not relevant to this request.',
        },
        contextPreview: {
          text: assembled.text,
          approxTokens: assembled.approxTokens,
          truncated: assembled.truncated,
        },
        ai,
        ranAt: new Date().toISOString(),
      };
      await db
        .update(skillVersions)
        .set({
          testResults: {
            versionId: row.id,
            passed,
            ranAt: result.ranAt,
            validation: {
              valid: validation.valid,
              errors: validation.errors.length,
              warnings: validation.warnings.length,
            },
            audit: { blocking, warnings: result.audit.warnings },
            cases,
            ai: { status: ai.status, summary: ai.summary, details: ai.details ?? null },
          },
        })
        .where(eq(skillVersions.id, row.id));
      return result;
    },

    // ───── bindings ─────

    async bind(actor: Actor, skillId: string, input: BindInput): Promise<BindingView> {
      requireWriteOrScope(actor, 'skills:write');
      const skill = await loadSkill(db, actor, skillId);
      if (!['include', 'available', 'exclude'].includes(input.mode))
        throw new DomainError('validation_failed', 'Mode must be include, available or exclude.');
      const scopeId = await assertScopeTarget(actor, input.scopeType, input.scopeId);
      let pinned: string | null = null;
      if (input.pinnedVersionId) {
        const v = await loadVersion(db, actor, skill.id, input.pinnedVersionId);
        if (readHost(v.host).state !== 'published')
          throw new DomainError('conflict', 'Only a published version can be pinned in a binding.');
        pinned = v.id;
      }
      const [prior] = await db
        .select()
        .from(skillBindings)
        .where(
          and(
            eq(skillBindings.workspaceId, actor.workspaceId),
            eq(skillBindings.skillId, skill.id),
            eq(skillBindings.scopeType, input.scopeType),
            eq(skillBindings.scopeId, scopeId),
          ),
        );
      const values = {
        mode: input.mode as 'include',
        priority: input.priority ?? 0,
        pinnedVersionId: pinned,
        enabled: true,
      };
      let id: string;
      if (prior) {
        await db.update(skillBindings).set(values).where(eq(skillBindings.id, prior.id));
        id = prior.id;
      } else {
        const [row] = await db
          .insert(skillBindings)
          .values({
            workspaceId: actor.workspaceId,
            skillId: skill.id,
            scopeType: input.scopeType,
            scopeId,
            ...values,
          })
          .returning();
        id = row!.id;
      }
      await audit(db, actor, 'skills.bind', { type: 'skill', id: skill.id }, 'ok', {
        scopeType: input.scopeType,
        scopeId,
        mode: input.mode,
        pinnedVersionId: pinned,
      });
      const [view] = (await bindingViews(actor, { skillId: skill.id })).filter((b) => b.id === id);
      return view!;
    },

    async unbind(actor: Actor, bindingId: string) {
      requireWriteOrScope(actor, 'skills:write');
      if (!UUID.test(bindingId)) throw notFound('Binding');
      const [b] = await db
        .select()
        .from(skillBindings)
        .where(and(eq(skillBindings.id, bindingId), eq(skillBindings.workspaceId, actor.workspaceId)));
      if (!b) throw notFound('Binding');
      await db.delete(skillBindings).where(eq(skillBindings.id, b.id));
      await audit(db, actor, 'skills.unbind', { type: 'skill', id: b.skillId }, 'ok', {
        scopeType: b.scopeType,
        scopeId: b.scopeId,
      });
      return { id: b.id };
    },

    async listBindings(
      actor: Actor,
      filter: { skillId?: string; scopeType?: BindingScopeType; scopeId?: string } = {},
    ) {
      if (filter.skillId && !UUID.test(filter.skillId)) return [];
      return bindingViews(actor, filter);
    },

    selectForRun: selectForRunImpl,
  };
}

export type SkillService = ReturnType<typeof createSkillService>;

/** Adapts the service to the run engine's skill source interface. */
export function asRunSkillSource(service: Pick<SkillService, 'selectForRun'>): RunSkillSource {
  return {
    async select(actor, ctx) {
      return (await service.selectForRun(actor, ctx)).skills;
    },
  };
}

/**
 * Advisory skill guidance for one model call made outside a workflow (offer advisor, interview prep, follow-ups),
 * selected the same way as for a workflow step. When selection fails the call runs without skills instead of
 * failing: the operation contract alone is still a complete instruction.
 */
export async function selectPromptSkills(
  source: RunSkillSource | undefined,
  actor: Actor,
  ctx: RunSkillContext,
): Promise<Array<Pick<RunSkill, 'versionId' | 'name' | 'instructions' | 'references'>>> {
  if (!source) return [];
  try {
    const picked = await source.select(actor, ctx);
    return picked.map((s) => ({
      versionId: s.versionId,
      name: s.name,
      instructions: s.instructions,
      ...(s.references ? { references: s.references } : {}),
    }));
  } catch {
    return [];
  }
}
