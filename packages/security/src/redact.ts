/**
 * Redaction for logs/errors/UI and secret scanning for repository content (SPEC §6.3, §18.1 "Secrets", "Logs").
 *
 * Pattern-based detection is best effort: it reduces accidental exposure but is not a guarantee. Callers must still
 * avoid logging raw secrets in the first place.
 */

export const REDACTED = '[REDACTED]';

export type SecretType =
  | 'private_key'
  | 'anthropic_api_key'
  | 'openai_api_key'
  | 'github_token'
  | 'aws_access_key_id'
  | 'aws_secret_access_key'
  | 'google_api_key'
  | 'slack_token'
  | 'stripe_key'
  | 'jwt'
  | 'authorization_header'
  | 'url_credentials'
  | 'generic_secret_assignment';

interface SecretPattern {
  type: SecretType;
  /** Must be global. */
  re: RegExp;
  /** Produces the redacted replacement for a match. Defaults to REDACTED. */
  replace?: (match: string, ...groups: string[]) => string;
}

const GENERIC_KEY =
  '[A-Za-z0-9_.-]*?(?:api[_-]?key|apikey|secret|password|passwd|pwd|token|private[_-]?key|access[_-]?key|credentials?)';

const PATTERNS: SecretPattern[] = [
  {
    type: 'private_key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { type: 'anthropic_api_key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { type: 'openai_api_key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { type: 'github_token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
  { type: 'aws_access_key_id', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
  {
    type: 'aws_secret_access_key',
    re: /(\baws_?secret_?access_?key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})\b/gi,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  { type: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: 'slack_token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { type: 'stripe_key', re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}/g },
  {
    // Explicit header context: any scheme, any value.
    type: 'authorization_header',
    re: /(\b(?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token|Digest)\s+)?)([^\s"',;]{4,})/gi,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  {
    // Bare "Bearer <credential>": the value must look like a credential (digit or token punctuation), not prose.
    type: 'authorization_header',
    re: /\b(Bearer\s+)(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=])([A-Za-z0-9._~+/=-]{8,})/gi,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  {
    type: 'url_credentials',
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)(@)/gi,
    replace: (_m, prefix, _pw, at) => `${prefix}${REDACTED}${at}`,
  },
  {
    type: 'generic_secret_assignment',
    re: new RegExp(`(["']?\\b${GENERIC_KEY}\\b["']?\\s*[:=]\\s*)(["']?)([^\\s"'&,;]{4,})`, 'gi'),
    replace: (_m, prefix, quote) => `${prefix}${quote}${REDACTED}`,
  },
];

/** Replaces credential-shaped substrings with [REDACTED]. Safe to call repeatedly (idempotent). */
export function redactSecrets(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text;
  let out = text;
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    out = out.replace(p.re, (match: string, ...rest: unknown[]) => {
      if (match.includes(REDACTED) && p.type === 'generic_secret_assignment') return match;
      if (!p.replace) return REDACTED;
      // String.replace passes (match, ...groups, offset, input[, namedGroups]); groups end at the numeric offset.
      const offsetIdx = rest.findIndex((r) => typeof r === 'number');
      const groups = rest.slice(0, offsetIdx).map((g) => (typeof g === 'string' ? g : ''));
      return p.replace(match, ...groups);
    });
  }
  return out;
}

const SENSITIVE_KEY_SUFFIX =
  /(password|passwd|passphrase|secret|token|apikey|authorization|cookie|credential|credentials|privatekey|accesskey|sessionid|bearer|encryptionkey|signingkey)$/;
const SENSITIVE_KEY_EXACT = new Set(['auth', 'pwd', 'pass', 'pin', 'otp', 'setcookie', 'key']);

/** True for object keys whose values must never be logged (password, apiKey, X-Api-Key, refresh_token, ...). */
export function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_KEY_EXACT.has(k) || SENSITIVE_KEY_SUFFIX.test(k);
}

export interface RedactObjectOptions {
  maxDepth?: number;
}

/** Deep-copies a value for logging: sensitive keys -> [REDACTED], strings pattern-redacted, cycles/depth bounded. */
export function redactObject(value: unknown, options: RedactObjectOptions = {}): unknown {
  const maxDepth = options.maxDepth ?? 12;
  const seen = new WeakSet<object>();

  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return redactSecrets(v);
    if (v === null || typeof v !== 'object') {
      return typeof v === 'function' || typeof v === 'symbol' ? `[${typeof v}]` : v;
    }
    if (seen.has(v)) return '[Circular]';
    if (depth >= maxDepth) return '[MaxDepth]';
    seen.add(v);
    try {
      if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
      if (v instanceof Uint8Array || v instanceof ArrayBuffer) return `[Binary ${v.byteLength} bytes]`;
      if (v instanceof Error) {
        const out: Record<string, unknown> = { name: v.name, message: redactSecrets(v.message) };
        const code = (v as { code?: unknown }).code;
        if (typeof code === 'string' || typeof code === 'number') out.code = code;
        if (v.stack) out.stack = redactSecrets(v.stack);
        if (v.cause !== undefined) out.cause = walk(v.cause, depth + 1);
        return out;
      }
      if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
      if (v instanceof Map) {
        const out: Record<string, unknown> = {};
        for (const [k, val] of v)
          out[String(k)] = isSensitiveKey(String(k)) ? REDACTED : walk(val, depth + 1);
        return out;
      }
      if (v instanceof Set) return [...v].map((item) => walk(item, depth + 1));
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) {
        out[k] = isSensitiveKey(k) && val !== null && val !== undefined ? REDACTED : walk(val, depth + 1);
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };

  return walk(value, 0);
}

export interface SecretFinding {
  type: SecretType;
  /** 1-based line of the match start. */
  line: number;
  /** 1-based column of the match start. */
  column: number;
  /** Masked hint, never the secret itself. */
  preview: string;
}

const PLACEHOLDER_VALUE =
  /^(?:\$\{|<|\{\{|%|process\.env|os\.environ|env\(|changeme|change-me|your[_-]|example|xxx+|\*+$|\.\.\.)/i;

/** Stricter generic rule for code: a quoted literal of 8+ chars assigned to a secret-looking name. */
const SCAN_GENERIC = new RegExp(`["']?\\b${GENERIC_KEY}\\b["']?\\s*[:=]\\s*(["'])([^"'\\s]{8,})\\1`, 'gi');

/**
 * Finds credential-shaped content (used before storing or transmitting repository content, SPEC §6.3).
 * Findings carry type and position plus a masked preview; the secret value is never returned.
 */
export function scanForSecrets(text: string): SecretFinding[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const position = (index: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: index - lineStarts[lo]! + 1 };
  };

  const findings: SecretFinding[] = [];
  const covered: [number, number][] = [];
  const overlaps = (s: number, e: number) => covered.some(([a, b]) => s < b && e > a);

  const add = (type: SecretType, start: number, end: number, value: string) => {
    if (overlaps(start, end)) return;
    covered.push([start, end]);
    const pos = position(start);
    findings.push({ type, ...pos, preview: previewOf(type, value) });
  };

  for (const p of PATTERNS) {
    if (p.type === 'generic_secret_assignment' || p.type === 'authorization_header') continue;
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) add(p.type, m.index, m.index + m[0].length, m[0]);
  }
  for (const m of text.matchAll(/\b(Bearer)\s+([A-Za-z0-9._~+/=-]{20,})/g)) {
    add('authorization_header', m.index, m.index + m[0].length, m[2]!);
  }
  SCAN_GENERIC.lastIndex = 0;
  for (const m of text.matchAll(SCAN_GENERIC)) {
    const value = m[2]!;
    if (PLACEHOLDER_VALUE.test(value)) continue;
    add('generic_secret_assignment', m.index, m.index + m[0].length, value);
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

function previewOf(type: SecretType, value: string): string {
  if (type === 'private_key') return '-----BEGIN … PRIVATE KEY----- [REDACTED]';
  const head = value.slice(0, Math.min(4, Math.floor(value.length / 4)));
  return `${head}…[${value.length} chars]`;
}

// ---------------------------------------------------------------------------------------------------------------
// Repository path filter (SPEC §6.3): never fetch/store secrets, keys, binaries, vendored or generated content.

const IGNORED_DIRS = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'third_party',
  'dist',
  'build',
  'out',
  'target',
  'generated',
  '__generated__',
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.terraform',
  '.gradle',
  '.idea',
  '.ssh',
  '.gnupg',
  '.aws',
]);

const SECRET_FILE_NAMES = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'credentials',
  'credentials.json',
  'client_secret.json',
  'service-account.json',
  'secrets.json',
  'secrets.yml',
  'secrets.yaml',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  '.git-credentials',
  '.dockercfg',
  'known_hosts',
  'authorized_keys',
]);

const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist']);

const SECRET_EXTENSIONS = new Set([
  'pem',
  'key',
  'p12',
  'pfx',
  'jks',
  'keystore',
  'der',
  'gpg',
  'pgp',
  'asc',
  'kdbx',
  'ppk',
  'tfstate',
  'tfvars',
]);

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'tif',
  'tiff',
  'avif',
  'heic',
  'psd',
  'pdf',
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'tar',
  '7z',
  'rar',
  'jar',
  'war',
  'ear',
  'class',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'o',
  'a',
  'lib',
  'obj',
  'wasm',
  'pyc',
  'pyo',
  'mp3',
  'mp4',
  'm4a',
  'wav',
  'ogg',
  'mov',
  'avi',
  'mkv',
  'webm',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'sqlite',
  'sqlite3',
  'db',
  'lockb',
  'dmg',
  'iso',
  'apk',
  'ipa',
  'deb',
  'rpm',
  'docx',
  'xlsx',
  'pptx',
]);

const LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'gemfile.lock',
  'composer.lock',
  'go.sum',
  'mix.lock',
  'pubspec.lock',
  'packages.lock.json',
]);

export interface RepoPathOptions {
  ignoreLockfiles?: boolean;
}

/** True when a repository path must be skipped (secrets, keys, binaries, vendored/generated/build output). */
export function isIgnoredRepoPath(path: string, options: RepoPathOptions = {}): boolean {
  const segments = path
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0) return true;
  const name = segments.at(-1)!.toLowerCase();
  for (const dir of segments.slice(0, -1)) if (IGNORED_DIRS.has(dir.toLowerCase())) return true;

  if (name === '.env' || (name.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(name))) return true;
  if (name.endsWith('.env') && !SAFE_ENV_TEMPLATES.has(name)) return true;
  if (SECRET_FILE_NAMES.has(name)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(name)) return true;
  if (/^service[-_]account.*\.json$/.test(name)) return true;
  if (/\.(generated|min)\.[a-z0-9]+$/.test(name) || name.endsWith('.map')) return true;

  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  if (ext && (SECRET_EXTENSIONS.has(ext) || BINARY_EXTENSIONS.has(ext))) return true;
  if (options.ignoreLockfiles && LOCKFILES.has(name)) return true;
  return false;
}

/**
 * A log-safe description of an unknown error. ORM errors embed the failed SQL and ALL bound parameters in `message`
 * (for example a whole CV text or a password hash), so those are reduced to the driver's own short message and
 * SQLSTATE code; everything else is secret-redacted and truncated.
 */
export function safeErrorMessage(error: unknown, maxLength = 300): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (/^Failed query:/i.test(error.message)) {
    const cause = (error as { cause?: unknown }).cause as { message?: unknown; code?: unknown } | undefined;
    const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
    const msg = typeof cause?.message === 'string' ? `: ${cause.message}` : '';
    return redactSecrets(`Database query failed${code}${msg}`).slice(0, maxLength);
  }
  return redactSecrets(error.message).slice(0, maxLength);
}
