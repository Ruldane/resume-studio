import { DomainError } from '@resume-studio/domain';
import { detectTerms } from '@resume-studio/intelligence';
import {
  isIgnoredRepoPath,
  redactSecrets,
  type SafeFetchOptions,
  type SafeFetchResult,
  scanForSecrets,
} from '@resume-studio/security';
import {
  type ClaimDraft,
  EXTRACTOR_NAME,
  EXTRACTOR_VERSION,
  type Extraction,
  type GithubRef,
  MAX_SNAPSHOT_CHARS,
  type SpanDraft,
  slugKey,
  stripControlChars,
} from './evidence-extract';

/** Injected in tests; production uses safeFetch (SSRF-safe, size/time-limited). */
export type FetchLike = (
  url: string,
  options?: SafeFetchOptions,
) => Promise<Pick<SafeFetchResult, 'status' | 'contentType' | 'body' | 'text'>>;

const API = 'https://api.github.com';
const MAX_README_TERMS = 25;
const MAX_ENTRIES = 80;
const MANIFESTS = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'cargo.toml',
  'pom.xml',
  'build.gradle',
  'gemfile',
  'composer.json',
]);

interface RepoInfo {
  full_name?: string;
  html_url?: string;
  description?: string | null;
  language?: string | null;
  topics?: string[];
  license?: { spdx_id?: string | null } | null;
  fork?: boolean;
  archived?: boolean;
  private?: boolean;
  stargazers_count?: number;
  default_branch?: string;
  pushed_at?: string | null;
}

export interface GithubRead {
  text: string;
  extraction: Extraction;
  meta: {
    repository: string;
    url: string;
    defaultBranch: string | undefined;
    commitSha: string | undefined;
    readmePath: string | undefined;
    readmeBlobSha: string | undefined;
    entriesListed: number;
    entriesSkipped: number;
    secretFindings: number;
    fork: boolean;
    archived: boolean;
  };
}

async function getJson<T>(fetchImpl: FetchLike, path: string, required: boolean): Promise<T | null> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(`${API}${path}`, {
      accept: ['application/json'],
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 15_000,
      maxRedirects: 2,
      userAgent: 'ResumeStudio/0.1 (github-read)',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
  } catch (err) {
    if (!required) return null;
    if (err instanceof DomainError) throw err;
    throw new DomainError(
      'unavailable',
      'GitHub could not be reached. Paste the README or notes as text instead.',
      undefined,
      true,
    );
  }
  if (res.status === 404) {
    if (required)
      throw new DomainError(
        'not_found',
        'Repository not found, or it is not public. Private repositories need an explicit read-only connection.',
      );
    return null;
  }
  if (res.status === 403 || res.status === 429) {
    if (required)
      throw new DomainError(
        'rate_limited',
        'GitHub rate-limited this request. Try again later or paste the README as text.',
        undefined,
        true,
      );
    return null;
  }
  if (res.status < 200 || res.status >= 300) {
    if (required)
      throw new DomainError('unavailable', `GitHub responded with status ${res.status}.`, undefined, true);
    return null;
  }
  try {
    return JSON.parse(res.text()) as T;
  } catch {
    if (required) throw new DomainError('unavailable', 'GitHub returned an unreadable response.');
    return null;
  }
}

const enc = (s?: string) => (s ? `?ref=${encodeURIComponent(s)}` : '');

/**
 * Reads one public repository through the GitHub REST API only: metadata, README and the top-level listing.
 * Never clones, never executes anything, skips ignored/secret paths and redacts secrets before anything is stored.
 * Claims are `repository_observed` and never assert authorship, ownership or production use (A06).
 */
export async function readGithubRepository(ref: GithubRef, fetchImpl: FetchLike): Promise<GithubRead> {
  const base = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const info = await getJson<RepoInfo>(fetchImpl, base, true);
  if (!info || typeof info !== 'object')
    throw new DomainError('unavailable', 'GitHub returned an unreadable response.');
  if (info.private)
    throw new DomainError(
      'forbidden',
      'Private repositories are not read without an explicit read-only connection.',
    );
  const branch = ref.ref ?? info.default_branch;
  const [readme, contents, commits] = await Promise.all([
    getJson<{ path?: string; sha?: string; content?: string; encoding?: string }>(
      fetchImpl,
      `${base}/readme${enc(branch)}`,
      false,
    ),
    getJson<Array<{ name?: string; type?: string }>>(fetchImpl, `${base}/contents/${enc(branch)}`, false),
    getJson<Array<{ sha?: string }>>(
      fetchImpl,
      `${base}/commits?per_page=1${branch ? `&sha=${encodeURIComponent(branch)}` : ''}`,
      false,
    ),
  ]);
  const commitSha =
    Array.isArray(commits) && typeof commits[0]?.sha === 'string' ? commits[0].sha : undefined;

  let readmeRaw = '';
  if (readme?.content && readme.encoding === 'base64') {
    readmeRaw = Buffer.from(readme.content.replace(/\s/g, ''), 'base64').toString('utf8');
  }
  const secretFindings = scanForSecrets(readmeRaw).length;
  const readmeText = redactSecrets(stripControlChars(readmeRaw.replace(/\r\n?/g, '\n')));

  const fullName = `${ref.owner}/${ref.repo}`;
  const url = `https://github.com/${fullName}`;
  const entries = (Array.isArray(contents) ? contents : []).filter(
    (e) => typeof e?.name === 'string' && /^[\w.@+-]{1,100}$/.test(e.name!),
  );
  const kept = entries
    .filter((e) => !isIgnoredRepoPath(e.type === 'dir' ? `${e.name}/index` : e.name!))
    .slice(0, MAX_ENTRIES);

  // Build the snapshot document while recording exact offsets for each observed fact.
  let text = '';
  const spans: SpanDraft[] = [];
  const claims: ClaimDraft[] = [];
  let lineNo = 0;
  const line = (label: string, value: string | undefined, path?: string) => {
    if (value === undefined || value === '') return null;
    const start = text.length + label.length;
    text += `${label}${value}\n`;
    lineNo++;
    return { start, end: start + value.length, line: lineNo, path };
  };
  const span = (r: { start: number; end: number; line: number; path?: string }): number => {
    spans.push({
      start: r.start,
      end: r.end,
      lineStart: r.line,
      lineEnd: r.line,
      ...(r.path && { path: r.path }),
      ...(commitSha && { commitSha }),
    });
    return spans.length - 1;
  };
  const repoKey = `repo:${fullName.toLowerCase()}`;
  const unconfirmed = {
    authorship: 'unconfirmed',
    needsConfirmation: ['authorship', 'individual contribution', 'production use'],
  };
  const add = (
    c: Omit<ClaimDraft, 'verification' | 'entityKey' | 'entityLabel'> & {
      entityKey?: string;
      entityLabel?: string;
    },
  ) => claims.push({ verification: 'repository_observed', entityKey: repoKey, entityLabel: fullName, ...c });

  const header = line('Repository: ', fullName);
  line('URL: ', url);
  line('Description: ', info.description?.replace(/\s+/g, ' ').trim().slice(0, 500) || undefined);
  const lang = line('Primary language: ', info.language ?? undefined);
  const topicsLine = line('Topics: ', info.topics?.length ? info.topics.slice(0, 20).join(', ') : undefined);
  line(
    'License: ',
    info.license?.spdx_id && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : undefined,
  );
  line('Fork: ', info.fork ? 'yes' : 'no');
  line('Archived: ', info.archived ? 'yes' : 'no');
  line('Default branch: ', info.default_branch);
  line('Last pushed: ', info.pushed_at ?? undefined);
  line('Commit: ', commitSha);

  if (header) {
    add({
      predicate: 'other',
      value: { kind: 'repository', url, fork: !!info.fork, archived: !!info.archived, ...unconfirmed },
      valueText: `Public repository ${fullName}${info.fork ? ' (fork)' : ''}`,
      precision: 'exact',
      confidenceHint: 40,
      span: span(header),
    });
  }
  if (lang && info.language) {
    const canonical = detectTerms(info.language)[0]?.canonical ?? info.language;
    add({
      predicate: 'used_skill',
      entityKey: `skill:${slugKey(canonical)}`,
      entityLabel: canonical,
      value: { skill: canonical, observedIn: 'primary language', repository: fullName, ...unconfirmed },
      valueText: `${canonical} (primary language of ${fullName})`,
      precision: 'unknown',
      confidenceHint: 45,
      span: span(lang),
    });
  }
  if (topicsLine && info.topics) {
    const seen = new Set<string>();
    for (const t of info.topics.slice(0, 20)) {
      const hit = detectTerms(t)[0];
      if (!hit || seen.has(hit.canonical)) continue;
      seen.add(hit.canonical);
      add({
        predicate: 'used_skill',
        entityKey: `skill:${slugKey(hit.canonical)}`,
        entityLabel: hit.canonical,
        value: {
          skill: hit.canonical,
          observedIn: 'repository topics',
          repository: fullName,
          ...unconfirmed,
        },
        valueText: `${hit.canonical} (topic of ${fullName})`,
        precision: 'unknown',
        confidenceHint: 40,
        span: span(topicsLine),
      });
    }
  }

  if (kept.length) {
    text += '\nTop-level entries:\n';
    lineNo += 2;
    for (const e of kept) {
      const label = e.type === 'dir' ? `${e.name}/` : e.name!;
      const start = text.length + 2;
      text += `- ${label}\n`;
      lineNo++;
      const r = { start, end: start + label.length, line: lineNo, path: e.name! };
      const lower = e.name!.toLowerCase();
      if (e.type === 'dir' && /^(tests?|__tests__|spec|specs)$/.test(lower)) {
        add({
          predicate: 'other',
          value: { kind: 'repository_has_tests', path: e.name, ...unconfirmed },
          valueText: `${fullName} contains a ${e.name}/ directory`,
          precision: 'exact',
          confidenceHint: 55,
          span: span(r),
        });
      } else if (lower === 'dockerfile') {
        add({
          predicate: 'other',
          value: { kind: 'repository_has_dockerfile', path: e.name, ...unconfirmed },
          valueText: `${fullName} contains a Dockerfile`,
          precision: 'exact',
          confidenceHint: 55,
          span: span(r),
        });
      } else if (MANIFESTS.has(lower)) {
        add({
          predicate: 'other',
          value: { kind: 'repository_manifest', path: e.name, ...unconfirmed },
          valueText: `${fullName} contains ${e.name}`,
          precision: 'exact',
          confidenceHint: 50,
          span: span(r),
        });
      }
    }
  }

  if (readmeText.trim()) {
    const readmePath = readme?.path ?? 'README';
    text += `\nREADME (${readmePath}):\n`;
    const readmeStart = text.length;
    const room = Math.max(0, MAX_SNAPSHOT_CHARS - readmeStart);
    const body = readmeText.slice(0, room);
    text += `${body}\n`;
    const seen = new Set<string>();
    for (const t of detectTerms(body)) {
      if (seen.has(t.canonical)) continue;
      seen.add(t.canonical);
      if (seen.size > MAX_README_TERMS) break;
      const s = readmeStart + t.start;
      const lineIdx = body.slice(0, t.start).split('\n').length;
      spans.push({
        start: s,
        end: readmeStart + t.end,
        lineStart: lineIdx,
        lineEnd: lineIdx,
        path: readmePath,
        ...(commitSha && { commitSha }),
      });
      add({
        predicate: 'used_skill',
        entityKey: `skill:${slugKey(t.canonical)}`,
        entityLabel: t.canonical,
        value: { skill: t.canonical, observedIn: 'README', repository: fullName, ...unconfirmed },
        valueText: `${t.canonical} (mentioned in the README of ${fullName})`,
        precision: 'unknown',
        confidenceHint: 35,
        span: spans.length - 1,
      });
    }
  }

  return {
    text,
    extraction: {
      method: 'heuristic',
      extractor: `${EXTRACTOR_NAME}-github`,
      extractorVersion: EXTRACTOR_VERSION,
      spans,
      claims,
    },
    meta: {
      repository: fullName,
      url,
      defaultBranch: info.default_branch,
      commitSha,
      readmePath: readme?.path,
      readmeBlobSha: readme?.sha,
      entriesListed: kept.length,
      entriesSkipped: entries.length - kept.length,
      secretFindings,
      fork: !!info.fork,
      archived: !!info.archived,
    },
  };
}
