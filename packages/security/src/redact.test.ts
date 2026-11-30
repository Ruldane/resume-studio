import { describe, expect, it } from 'vitest';
import { isIgnoredRepoPath, REDACTED, redactObject, redactSecrets, scanForSecrets } from './redact';

// Fixtures are assembled at runtime so that this file never contains a literal credential-shaped string.
const j = (...parts: string[]) => parts.join('');
const fake = {
  openai: j('sk-', 'proj-', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'),
  openaiLegacy: j('sk-', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'),
  anthropic: j('sk-', 'ant-', 'api03-', 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe'),
  ghp: j('ghp', '_', 'abcdefghijklmnopqrstuvwxyz0123456789'),
  githubPat: j('github', '_pat_', '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz'),
  aws: j('AK', 'IA', 'IOSFODNN7EXAMPLE'),
  jwt: j(
    'eyJhbGciOiJIUzI1NiJ9',
    '.',
    'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
    '.',
    'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ),
  google: j('AI', 'za', 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'),
  slack: j('xo', 'xb-', '123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx'),
  pem: j(
    '-----BEGIN ',
    'RSA PRIVATE KEY-----\n',
    'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n',
    'VTLw7onLRnrq0/IzW7yWR7QkrmBL7jTKEn5u+qKhbwKfBstIs+bMY2Zkp18gnTxK\n',
    '-----END ',
    'RSA PRIVATE KEY-----',
  ),
};

describe('redactSecrets', () => {
  it.each([
    ['OpenAI project key', fake.openai],
    ['OpenAI legacy key', fake.openaiLegacy],
    ['Anthropic key', fake.anthropic],
    ['GitHub classic token', fake.ghp],
    ['GitHub fine-grained token', fake.githubPat],
    ['AWS access key id', fake.aws],
    ['JWT', fake.jwt],
    ['Google API key', fake.google],
    ['Slack token', fake.slack],
  ])('redacts %s', (_label, secret) => {
    const out = redactSecrets(`error calling provider with ${secret} at 12:00`);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
    expect(out).toContain('error calling provider with');
    expect(out).toContain('at 12:00');
  });

  it('redacts bearer and basic authorization values', () => {
    const out = redactSecrets('Authorization: Bearer abc.def-ghi_123456 next');
    expect(out).not.toContain('abc.def-ghi_123456');
    expect(out).toContain('Bearer');
    expect(redactSecrets('authorization: Basic dXNlcjpwYXNzd29yZA==')).not.toContain('dXNlcjpwYXNzd29yZA==');
  });

  it('redacts generic key=value assignments', () => {
    for (const s of [
      'api_key=supersecretvalue1',
      'apiKey: "supersecretvalue1"',
      'password=hunter2hunter2',
      'client_secret = supersecretvalue1',
      'ACCESS_TOKEN=supersecretvalue1',
      '?token=supersecretvalue1&x=1',
    ]) {
      const out = redactSecrets(s);
      expect(out, s).not.toMatch(/supersecretvalue1|hunter2hunter2/);
    }
    expect(redactSecrets('?token=supersecretvalue1&x=1')).toContain('&x=1');
  });

  it('redacts PEM private key blocks', () => {
    const out = redactSecrets(`config:\n${fake.pem}\nend`);
    expect(out).not.toContain('MIIEowIBAAKCAQEA');
    expect(out).toContain('config:');
    expect(out).toContain('end');
  });

  it('redacts credentials embedded in URLs', () => {
    const out = redactSecrets('postgres://resume:s3cretPass@db:5432/app');
    expect(out).not.toContain('s3cretPass');
    expect(out).toContain('db:5432/app');
  });

  it('leaves ordinary prose untouched', () => {
    const text = 'Led a team of 5 engineers; skills: TypeScript, AWS, tokenization. Task-based work.';
    expect(redactSecrets(text)).toBe(text);
    const prose = 'Basic understanding of token rotation, bearer authentication and Token management.';
    expect(redactSecrets(prose)).toBe(prose);
  });
});

describe('redactObject', () => {
  it('redacts sensitive keys deeply and string values by pattern', () => {
    const input = {
      provider: 'openai',
      apiKey: 'abc',
      nested: {
        password: 'p',
        clientSecret: 's',
        authorization: 'Bearer x',
        refresh_token: 'r',
        tokenCount: 42,
      },
      headers: { Cookie: 'sid=1', 'X-Api-Key': 'k', accept: 'text/html' },
      list: [{ secret: 'x' }, `see ${fake.ghp}`],
      count: 3,
      ok: true,
      nothing: null,
    };
    const out = redactObject(input) as typeof input;
    expect(out.provider).toBe('openai');
    expect(out.apiKey).toBe(REDACTED);
    expect(out.nested.password).toBe(REDACTED);
    expect(out.nested.clientSecret).toBe(REDACTED);
    expect(out.nested.authorization).toBe(REDACTED);
    expect(out.nested.refresh_token).toBe(REDACTED);
    expect(out.nested.tokenCount).toBe(42);
    expect(out.headers.Cookie).toBe(REDACTED);
    expect(out.headers['X-Api-Key']).toBe(REDACTED);
    expect(out.headers.accept).toBe('text/html');
    expect((out.list[0] as { secret: string }).secret).toBe(REDACTED);
    expect(out.list[1]).not.toContain(fake.ghp);
    expect(out.count).toBe(3);
    expect(out.ok).toBe(true);
    expect(out.nothing).toBeNull();
    expect(input.apiKey).toBe('abc');
  });

  it('handles cycles, errors and depth safely', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(() => redactObject(a)).not.toThrow();
    const err = new Error(`failed with ${fake.openai}`);
    const out = redactObject({ err }) as { err: { message: string; name: string } };
    expect(out.err.message).not.toContain(fake.openai);
    expect(out.err.name).toBe('Error');
  });
});

describe('scanForSecrets', () => {
  it('finds a PEM key and an AWS key in a code snippet with line numbers', () => {
    const snippet = [
      'import boto3',
      `AWS_ACCESS_KEY_ID = "${fake.aws}"`,
      'def handler():',
      '    pass',
      `KEY = """${fake.pem}"""`,
    ].join('\n');
    const findings = scanForSecrets(snippet);
    const types = findings.map((f) => f.type);
    expect(types).toContain('aws_access_key_id');
    expect(types).toContain('private_key');
    expect(findings.find((f) => f.type === 'aws_access_key_id')!.line).toBe(2);
    expect(findings.find((f) => f.type === 'private_key')!.line).toBe(5);
    for (const f of findings) {
      expect(JSON.stringify(f)).not.toContain(fake.aws);
      expect(JSON.stringify(f)).not.toContain('MIIEowIBAAKCAQEA');
    }
  });

  it('finds provider tokens and generic assignments', () => {
    const text = `const a = '${fake.anthropic}';\nconst b = '${fake.ghp}';\npassword = "correcthorsebattery"`;
    const types = scanForSecrets(text).map((f) => f.type);
    expect(types).toEqual(
      expect.arrayContaining(['anthropic_api_key', 'github_token', 'generic_secret_assignment']),
    );
  });

  it('returns nothing for clean code', () => {
    expect(scanForSecrets('export function add(a: number, b: number) {\n  return a + b;\n}\n')).toEqual([]);
  });
});

describe('isIgnoredRepoPath', () => {
  it.each([
    '.env',
    'config/.env.production',
    'certs/server.pem',
    'keys/deploy.key',
    '.ssh/id_rsa',
    'id_ed25519',
    'secrets/app.p12',
    'node_modules/react/index.js',
    'packages/a/node_modules/x.js',
    'vendor/lib.go',
    'dist/bundle.js',
    'build/output.css',
    'src/generated/schema.ts',
    'assets/logo.png',
    'bin/tool.exe',
    'archive.zip',
    'credentials.json',
    '.git/config',
    'C:\\repo\\node_modules\\x.js',
  ])('ignores %s', (p) => {
    expect(isIgnoredRepoPath(p)).toBe(true);
  });

  it.each([
    'src/index.ts',
    'README.md',
    'package.json',
    'docs/architecture.md',
    '.env.example',
    'tests/build.test.ts',
  ])('keeps %s', (p) => {
    expect(isIgnoredRepoPath(p)).toBe(false);
  });

  it('optionally ignores lockfiles', () => {
    expect(isIgnoredRepoPath('pnpm-lock.yaml')).toBe(false);
    expect(isIgnoredRepoPath('pnpm-lock.yaml', { ignoreLockfiles: true })).toBe(true);
    expect(isIgnoredRepoPath('package-lock.json', { ignoreLockfiles: true })).toBe(true);
  });
});

describe('safeErrorMessage', () => {
  it('drops SQL and bound parameters from ORM errors but keeps the driver reason', async () => {
    const { safeErrorMessage } = await import('./redact');
    const cause = Object.assign(
      new Error('duplicate key value violates unique constraint "sources_dedupe_uq"'),
      {
        code: '23505',
      },
    );
    const orm = Object.assign(
      new Error(
        'Failed query: insert into "sources" (...) values ($1)\nparams: Jane Doe CV text, $argon2id$v=19$secret',
      ),
      { cause },
    );
    const out = safeErrorMessage(orm);
    expect(out).toContain('23505');
    expect(out).toContain('sources_dedupe_uq');
    expect(out).not.toContain('Jane Doe');
    expect(out).not.toContain('argon2id');
    expect(out).not.toContain('insert into');
  });

  it('redacts secrets in ordinary messages and bounds the length', async () => {
    const { safeErrorMessage } = await import('./redact');
    const out = safeErrorMessage(
      new Error(`call failed with key sk-ant-api03-${'a'.repeat(40)} ${'x'.repeat(1000)}`),
    );
    expect(out).not.toContain('sk-ant-api03');
    expect(out.length).toBeLessThanOrEqual(300);
    expect(safeErrorMessage('plain string')).toBe('unknown error');
  });
});
