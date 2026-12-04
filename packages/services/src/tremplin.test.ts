/**
 * Tremplin link: reader mapping (pure), endpoint policy, token handling, sync idempotency, access control and the gap
 * plan flow. Synthetic data only; the Tremplin transport is a scripted fake (the real one is tested in @resume-studio/mcp).
 */
import { randomBytes } from 'node:crypto';
import { auditEvents, evidenceClaims, sources, tremplinLinks } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { parseScorePercent, proofDate, readTremplinLearning } from './evidence-tremplin';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';
import {
  assertTremplinEndpoint,
  guessPostingLanguage,
  type TremplinClientPort,
  type TremplinTarget,
  TremplinToolError,
} from './tremplin';

const TOKEN = 'tmcp_0123456789abcdefghijklmnopqrstuv';

const PROOFS = [
  {
    id: 'p1',
    skill_id: 's1',
    skill_name: 'Anglais courant',
    kind: 'cv',
    label: 'CV importé',
    at: '2026-11-01T10:00:00Z',
  },
  {
    id: 'p2',
    skill_id: 's2',
    skill_name: 'Anglais courant',
    kind: 'quiz',
    label: 'Quiz « Valider mes acquis : Anglais courant » : 92 % (23/11)',
    at: '2026-11-23T09:30:00Z',
  },
  {
    id: 'p3',
    skill_id: 's3',
    skill_name: 'Python',
    kind: 'study',
    label: 'Session guidée « Environnement de travail et test de niveau Python » (18/11)',
    at: '2026-11-18T18:00:00Z',
  },
  {
    id: 'p4',
    skill_id: 's4',
    skill_name: 'LangChain',
    kind: 'program',
    label:
      'Programme LangChain et LangGraph en profondeur, puis exploration pratique des frameworks d’agents',
    at: '2026-11-20T08:00:00Z',
  },
  {
    id: 'p5',
    skill_id: 's5',
    skill_name: 'LangGraph',
    kind: 'program',
    label:
      'Programme LangChain et LangGraph en profondeur, puis exploration pratique des frameworks d’agents',
    at: '2026-11-19T08:00:00Z',
  },
  {
    id: 'p6',
    skill_id: 's6',
    skill_name: 'Docker',
    kind: 'badge',
    label: 'Unknown future kind',
    at: '2026-11-01',
  },
];

describe('Tremplin reader (pure)', () => {
  const read = readTremplinLearning(PROOFS, { now: new Date('2026-12-02T12:00:00Z') });
  const texts = read.extraction.claims.map((c) => c.valueText);

  it('skips CV-derived rows and unknown kinds, and counts them', () => {
    expect(read.items).toEqual({ quiz: 1, study: 1, program: 1, skippedCv: 1, skippedOther: 1 });
    expect(texts.join('\n')).not.toContain('CV importé');
    expect(read.extraction.claims).toHaveLength(3);
  });

  it('words a quiz with its parsed percentage and date, keeping the French label verbatim', () => {
    expect(texts).toContain(
      'Completed the Tremplin assessment "Quiz « Valider mes acquis : Anglais courant » : 92 % (23/11)" for the skill "Anglais courant" with a score of 92% on 2026-11-23.',
    );
  });

  it('omits the score when the label has no percentage', () => {
    const r = readTremplinLearning([
      { kind: 'quiz', skill_name: 'SQL', label: 'Quiz SQL', at: '2026-01-02' },
    ]);
    expect(r.extraction.claims[0]!.valueText).toBe(
      'Completed the Tremplin assessment "Quiz SQL" for the skill "SQL" on 2026-01-02.',
    );
  });

  it('words a study session as completed learning', () => {
    expect(texts).toContain(
      'Completed the guided study session "Session guidée « Environnement de travail et test de niveau Python » (18/11)" (skill: "Python") in Tremplin on 2026-11-18.',
    );
  });

  it('groups a programme into one claim that says learning, never mastery', () => {
    const program = texts.filter((t) => t.includes('learning programme'));
    expect(program).toHaveLength(1);
    expect(program[0]).toBe(
      'Currently following the Tremplin learning programme "Programme LangChain et LangGraph en profondeur, puis exploration pratique des frameworks d’agents" (started 2026-11-19), covering: LangChain, LangGraph.',
    );
    expect(program[0]).not.toMatch(/master|expert|proficien|certified|skilled in|knows/i);
    for (const c of read.extraction.claims) expect(c.predicate).toBe('other');
  });

  it('caps the skill list of a programme', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      kind: 'program',
      skill_name: `Skill ${String(i).padStart(2, '0')}`,
      label: 'Big programme',
      at: '2026-05-01',
    }));
    const text = readTremplinLearning(rows).extraction.claims[0]!.valueText;
    expect(text).toContain('Skill 11, and 8 more.');
    expect(text).not.toContain('Skill 12');
  });

  it('anchors every claim to the exact text of its snapshot line', () => {
    for (const c of read.extraction.claims) {
      const s = read.extraction.spans[c.span]!;
      const slice = read.text.slice(s.start, s.end);
      expect(read.text.split('\n')[s.lineStart - 1]).toContain(slice);
      expect(slice.length).toBeGreaterThan(5);
    }
    expect(read.text.startsWith('Tremplin learning record (imported 2026-12-02)')).toBe(true);
  });

  it('is empty when only CV rows exist, and ignores a malformed payload', () => {
    expect(readTremplinLearning([PROOFS[0]]).empty).toBe(true);
    expect(readTremplinLearning({ nope: true }).empty).toBe(true);
    expect(readTremplinLearning([null, 3, 'x', {}]).items.skippedOther).toBe(4);
  });

  it('parses dates and percentages defensively', () => {
    expect(proofDate('2026-11-23T23:59:00-05:00')).toBe('2026-11-23');
    expect(proofDate('garbage')).toBeNull();
    expect(proofDate(undefined)).toBeNull();
    expect(parseScorePercent('Quiz 87,5 %')).toBe(87.5);
    expect(parseScorePercent('Quiz 187 %')).toBeNull();
    expect(parseScorePercent('Quiz sans score')).toBeNull();
  });
});

describe('endpoint and language helpers', () => {
  it('allows public https and exact allow-listed host:port only', () => {
    const list = 'host.docker.internal:8000,127.0.0.1:8000';
    expect(assertTremplinEndpoint('http://host.docker.internal:8000/mcp', list).host).toBe(
      'host.docker.internal:8000',
    );
    expect(assertTremplinEndpoint('https://tremplin.example.org/mcp', list).protocol).toBe('https:');
    for (const bad of [
      'http://host.docker.internal:9000/mcp',
      'http://127.0.0.1:8000/mcp ',
      'http://169.254.169.254/latest',
      'http://tremplin.example.org/mcp',
      'ftp://x.example.org/mcp',
      'http://user:pw@127.0.0.1:8000/mcp',
    ]) {
      const act = () =>
        assertTremplinEndpoint(bad, bad.includes('127.0.0.1:8000/mcp ') ? 'localhost:8000' : list);
      expect(act, bad).toThrow(DomainError);
    }
    expect(() => assertTremplinEndpoint('http://localhost:8000/mcp', undefined)).toThrow(DomainError);
  });

  it('labels a posting french only when french words clearly dominate', () => {
    expect(
      guessPostingLanguage(
        'Nous recherchons un ingénieur pour rejoindre notre équipe. Vous serez en charge de la plateforme et des déploiements dans le cloud avec des outils modernes.',
      ),
    ).toBe('fr');
    expect(
      guessPostingLanguage('We are looking for an engineer to join our team and build the platform.'),
    ).toBe('en');
    expect(guessPostingLanguage('')).toBe('en');
  });
});

// ───────────────────────────── service ─────────────────────────────

interface Call {
  target: TremplinTarget;
  name: string;
  args: Record<string, unknown>;
}
const calls: Call[] = [];
let proofs: unknown = PROOFS;
let toolsVisible = ['skill_transfer_list_proofs', 'postings_write_posting', 'postings_relaunch_gap'];
let gapPlan: 'ok' | 'not_ready' | 'other' | 'replan_open' = 'ok';
let gapStatus: 'ready' | 'pending' | 'failed' = 'ready';
/** `named`: Tremplin's gap uses the posting's skill names; `renamed`: none of them; `empty`: nothing to add. */
let gapRows: 'named' | 'renamed' | 'empty' = 'named';
let writtenSkills: string[] = [];
let transportFails = false;
let clock = new Date('2026-12-02T12:00:00Z');

const fake: TremplinClientPort = {
  async listTools(target) {
    calls.push({ target, name: 'tools/list', args: {} });
    if (transportFails) throw new DomainError('unavailable', 'Tremplin could not be reached.');
    return { serverName: 'Tremplin', tools: toolsVisible.map((name) => ({ name })) };
  },
  async callTool(target, name, args) {
    calls.push({ target, name, args });
    if (transportFails) throw new DomainError('unavailable', 'Tremplin could not be reached.');
    if (name === 'skill_transfer_list_proofs') return proofs;
    if (name === 'postings_write_posting') {
      writtenSkills = ((args.skills ?? []) as Array<{ name: string }>).map((x) => x.name);
      return { posting: { id: 'posting-123', title: args.title }, created: true, session_id: null };
    }
    if (name === 'gap_get_gap') {
      const rows =
        gapRows === 'empty'
          ? [{ skill: 'Go', required: true, action: 'in_program' }]
          : gapRows === 'renamed'
            ? [
                { skill: 'Kotlin avancé', required: false, action: 'out_of_scope' },
                { skill: 'Elixir', required: true, action: 'to_add' },
              ]
            : writtenSkills.map((skill) => ({
                skill: skill.toUpperCase(),
                required: true,
                action: 'to_add',
              }));
      return { posting_id: args.posting_id, status: gapStatus, score: 40, rows, session_id: null };
    }
    if (name === 'postings_relaunch_gap') return { started: true };
    if (name === 'gap_plan_missing_skills') {
      if (gapPlan === 'not_ready')
        throw new TremplinToolError(name, 'gap_not_ready', 'The gap analysis is not ready yet.');
      if (gapPlan === 'other') throw new TremplinToolError(name, 'no_program', 'No validated program found.');
      if (gapPlan === 'replan_open')
        throw new TremplinToolError(
          name,
          'replan_open',
          'A replanning of this program is already in progress.',
        );
      return { proposal_id: 'prop-1' };
    }
    throw new Error(`unexpected tool ${name}`);
  },
};

const POSTING = `Senior Platform Engineer
Company: Northwind Cloud
Location: Remote (EU time zones)

About the role
You will build and operate the internal platform that our product teams use to ship software every day. We value clear
communication, careful engineering and steady ownership of what you build, from the first design to the last incident review.

Requirements
- Terraform in production environments
- Haskell for internal tooling
- Rust services for performance sensitive systems
- Strong Python skills
`;

let svc: Services;
let owner: Actor;
let close: () => Promise<void>;
let appId: string;

const token = (a: Actor, scopes: string[], candidateScope: string[] | null = [DEMO_CANDIDATE_ID]): Actor => ({
  kind: 'mcp_token',
  id: 'tok-1',
  workspaceId: a.workspaceId,
  role: 'viewer',
  candidateScope,
  scopes,
  label: 'agent',
});

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

async function link(candidateId = DEMO_CANDIDATE_ID) {
  return svc.tremplin.saveLink(owner, candidateId, { token: TOKEN });
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    tremplin: { client: fake, allowedHosts: 'host.docker.internal:8000,127.0.0.1:8000', now: () => clock },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  const app = await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: POSTING });
  appId = app.id;
}, 180_000);

afterAll(async () => {
  await close?.();
});

beforeEach(async () => {
  calls.length = 0;
  proofs = PROOFS;
  toolsVisible = ['skill_transfer_list_proofs', 'postings_write_posting', 'postings_relaunch_gap'];
  gapPlan = 'ok';
  gapStatus = 'ready';
  gapRows = 'named';
  writtenSkills = [];
  transportFails = false;
  clock = new Date('2026-12-02T12:00:00Z');
  await svc.tremplin.deleteLink(owner, DEMO_CANDIDATE_ID);
  await svc.tremplin.deleteLink(owner, DEMO_CANDIDATE_B_ID);
  // Each test starts without imported Tremplin evidence.
  await svc.db.delete(evidenceClaims).where(like(evidenceClaims.entityKey, 'tremplin:%'));
  await svc.db.delete(sources).where(eq(sources.kind, 'tremplin_learning'));
});

describe('link and token', () => {
  it('stores the token sealed, returns only a mask, and defaults to the Docker address with a Host override', async () => {
    const { link: saved } = await link();
    expect(saved).toMatchObject({
      url: 'http://host.docker.internal:8000/mcp',
      hostHeader: '127.0.0.1:8000',
      appUrl: 'http://127.0.0.1:5173',
      configured: true,
    });
    expect(saved.tokenMask).toMatch(/^••••/);
    expect(JSON.stringify(saved)).not.toContain(TOKEN);
    expect(JSON.stringify(await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID))).not.toContain(TOKEN);

    const [row] = await svc.db
      .select()
      .from(tremplinLinks)
      .where(eq(tremplinLinks.candidateId, DEMO_CANDIDATE_ID));
    expect(row!.secretCiphertext).toBeTruthy();
    expect(row!.secretCiphertext).not.toContain(TOKEN);
    const audits = JSON.stringify(await svc.db.select().from(auditEvents));
    expect(audits).not.toContain(TOKEN);
  });

  it('keeps the stored token when it is omitted from an update, and replaces it when sent', async () => {
    await link();
    const before = (await svc.db.select().from(tremplinLinks))[0]!.secretCiphertext;
    await svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { appUrl: 'http://127.0.0.1:5174/' });
    const mid = (await svc.db.select().from(tremplinLinks))[0]!;
    expect(mid.secretCiphertext).toBe(before);
    expect(mid.appUrl).toBe('http://127.0.0.1:5174');
    await svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { token: `${TOKEN}zzz` });
    expect((await svc.db.select().from(tremplinLinks))[0]!.secretCiphertext).not.toBe(before);
  });

  it('refuses a missing token on creation, disallowed addresses and a non-loopback Host override', async () => {
    await rejectsWith(svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, {}), 'validation_failed');
    await rejectsWith(
      svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { token: TOKEN, url: 'http://10.0.0.5:8000/mcp' }),
      'validation_failed',
    );
    await rejectsWith(
      svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { token: TOKEN, url: 'http://evil.example.org/mcp' }),
      'validation_failed',
    );
    await rejectsWith(
      svc.tremplin.saveLink(owner, DEMO_CANDIDATE_ID, { token: TOKEN, hostHeader: 'evil.example.org' }),
      'validation_failed',
    );
    expect((await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID)).link).toBeNull();
  });

  it('sends the sealed token and the Host override with every call', async () => {
    await link();
    await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(calls[0]!.target).toEqual({
      url: 'http://host.docker.internal:8000/mcp',
      hostHeader: '127.0.0.1:8000',
      token: TOKEN,
    });
  });

  it('is per candidate: a second candidate has no link', async () => {
    await link();
    expect((await svc.tremplin.getLink(owner, DEMO_CANDIDATE_B_ID)).link).toBeNull();
    await rejectsWith(svc.tremplin.sync(owner, DEMO_CANDIDATE_B_ID), 'validation_failed');
  });

  it('deletes the link', async () => {
    await link();
    await svc.tremplin.deleteLink(owner, DEMO_CANDIDATE_ID);
    expect((await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID)).link).toBeNull();
  });
});

describe('test connection', () => {
  it('reports the server, tool count and the required tools the token cannot see', async () => {
    await link();
    const r = await svc.tremplin.test(owner, DEMO_CANDIDATE_ID);
    expect(r).toEqual({
      ok: true,
      serverName: 'Tremplin',
      toolCount: 3,
      missingTools: ['gap_get_gap', 'gap_plan_missing_skills'],
    });
  });

  it('turns a connection failure into ok:false with the reason and remembers it', async () => {
    await link();
    transportFails = true;
    const r = await svc.tremplin.test(owner, DEMO_CANDIDATE_ID);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain('could not be reached');
    expect((await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID)).link!.lastError).toContain(
      'could not be reached',
    );
  });
});

describe('sync', () => {
  it('imports PROPOSED claims once and is idempotent', async () => {
    await link();
    const first = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(first).toMatchObject({
      created: 3,
      linked: 0,
      skippedRejected: 0,
      items: { quiz: 1, study: 1, program: 1, skippedCv: 1 },
    });
    expect(first.sourceId).toBeTruthy();
    const all = await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, {
      sourceId: first.sourceId!,
      merged: false,
    });
    expect(all.items).toHaveLength(3);
    expect(all.items.every((c) => c.assertionStatus === 'proposed')).toBe(true);

    const second = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(second.created).toBe(0);
    expect(second.sourceId).toBe(first.sourceId);
    const again = await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, {
      sourceId: first.sourceId!,
      merged: false,
    });
    expect(again.items).toHaveLength(3);

    const view = (await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID)).link!;
    expect(view.lastSyncAt).toBeInstanceOf(Date);
    expect(view.lastError).toBeNull();
  });

  it('adds a new snapshot to the same source on a later day without duplicating claims, and never re-proposes a rejected claim', async () => {
    await link();
    const first = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    const claims = (
      await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, { sourceId: first.sourceId!, merged: false })
    ).items;
    const quiz = claims.find((c) => c.valueText.startsWith('Completed the Tremplin assessment'))!;
    await svc.evidence.reject(owner, quiz.id);

    // The same day with the same record is a duplicate; a later day adds a snapshot but no new claims.
    clock = new Date('2027-01-15T10:00:00Z');
    const later = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(later.sourceId).toBe(first.sourceId);
    expect(later.created).toBe(0);
    expect(later.linked).toBe(2);
    expect(later.skippedRejected).toBe(1);

    proofs = [...PROOFS, { kind: 'study', skill_name: 'SQL', label: 'Session SQL', at: '2026-12-01' }];
    const third = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(third.sourceId).toBe(first.sourceId);
    expect(third.created).toBe(1);
    expect(third.skippedRejected).toBe(1);
  });

  it('does not create a source when only CV rows exist', async () => {
    await link();
    proofs = [PROOFS[0]];
    const r = await svc.tremplin.sync(owner, DEMO_CANDIDATE_ID);
    expect(r).toEqual({
      sourceId: null,
      created: 0,
      linked: 0,
      skippedRejected: 0,
      items: { quiz: 0, study: 0, program: 0, skippedCv: 1 },
    });
  });

  it('rejects an unexpected payload and records the error without secrets', async () => {
    await link();
    proofs = { nope: true };
    await rejectsWith(svc.tremplin.sync(owner, DEMO_CANDIDATE_ID), 'provider_error');
    const err = (await svc.tremplin.getLink(owner, DEMO_CANDIDATE_ID)).link!.lastError;
    expect(err).toContain('unexpected');
    expect(err).not.toContain(TOKEN);
  });
});

describe('access control', () => {
  it('refuses another workspace, viewers and tokens without the right scope', async () => {
    await link();
    const foreign = { ...owner, workspaceId: crypto.randomUUID() };
    await rejectsWith(svc.tremplin.getLink(foreign, DEMO_CANDIDATE_ID), 'not_found');
    await rejectsWith(svc.tremplin.sync(foreign, DEMO_CANDIDATE_ID), 'not_found');
    await rejectsWith(svc.tremplin.saveLink(foreign, DEMO_CANDIDATE_ID, { token: TOKEN }), 'not_found');
    await rejectsWith(svc.tremplin.planGap(foreign, appId), 'not_found');

    const viewer: Actor = { ...owner, role: 'viewer' };
    expect((await svc.tremplin.getLink(viewer, DEMO_CANDIDATE_ID)).link).not.toBeNull();
    await rejectsWith(svc.tremplin.saveLink(viewer, DEMO_CANDIDATE_ID, { token: TOKEN }), 'forbidden');
    await rejectsWith(svc.tremplin.sync(viewer, DEMO_CANDIDATE_ID), 'forbidden');
    await rejectsWith(svc.tremplin.planGap(viewer, appId), 'forbidden');

    await rejectsWith(svc.tremplin.sync(token(owner, ['candidates:read']), DEMO_CANDIDATE_ID), 'forbidden');
    await rejectsWith(svc.tremplin.planGap(token(owner, ['candidates:read']), appId), 'forbidden');
    // Tokens can read the status and sync with the evidence scope, but never set the token or address.
    expect(
      (await svc.tremplin.getLink(token(owner, ['candidates:read']), DEMO_CANDIDATE_ID)).link!.tokenMask,
    ).toBeTruthy();
    await svc.tremplin.sync(token(owner, ['profile:write']), DEMO_CANDIDATE_ID);
    await rejectsWith(
      svc.tremplin.saveLink(token(owner, ['*']), DEMO_CANDIDATE_ID, { token: TOKEN }),
      'forbidden',
    );
    await rejectsWith(svc.tremplin.deleteLink(token(owner, ['*']), DEMO_CANDIDATE_ID), 'forbidden');
    // A token limited to one candidate cannot reach another.
    await rejectsWith(
      svc.tremplin.getLink(token(owner, ['candidates:read'], [DEMO_CANDIDATE_B_ID]), DEMO_CANDIDATE_ID),
      'not_found',
    );
  });
});

describe('plan gap', () => {
  it('requires matching first', async () => {
    await link();
    await rejectsWith(svc.tremplin.planGap(owner, appId), 'validation_failed');
  });

  it('writes the posting once, starts the analysis and proposes the missing skills', async () => {
    await link();
    await svc.jobs.matchApplication(owner, appId);
    const r = await svc.tremplin.planGap(owner, appId);
    expect(r.status).toBe('proposed');
    expect(r.tremplinPostingId).toBe('posting-123');
    expect(r.openUrl).toBe('http://127.0.0.1:5173/career/postings/posting-123');
    expect(r.skillsSent.length).toBeGreaterThan(0);
    expect(r.skillsSent.length).toBeLessThanOrEqual(10);

    expect(calls.map((c) => c.name)).toEqual([
      'postings_write_posting',
      'postings_relaunch_gap',
      'gap_get_gap',
      'gap_plan_missing_skills',
    ]);
    const write = calls[0]!.args as {
      title: string;
      text: string;
      language: string;
      requirements: Array<{ required: boolean; skills?: string[] }>;
      skills: Array<{ name: string }>;
    };
    expect(write.title).toContain('Platform Engineer');
    expect(write.text.length).toBeGreaterThanOrEqual(300);
    expect(write.language).toBe('en');
    // Tremplin refuses a mandatory requirement that names no skill from `skills`.
    const names = new Set(write.skills.map((x) => x.name.toLowerCase()));
    for (const q of write.requirements.filter((x) => x.required)) {
      expect(q.skills?.length).toBeGreaterThan(0);
      for (const n of q.skills!) expect(names.has(n.toLowerCase())).toBe(true);
    }
    // The skills sent are Tremplin's own names for the gaps (upper-cased by the scripted Tremplin).
    expect(r.skillsSent.every((x) => x === x.toUpperCase())).toBe(true);
    expect(calls[3]!.args).toEqual({ posting_id: 'posting-123', skills: r.skillsSent });

    // A second run reuses the Tremplin posting.
    calls.length = 0;
    await svc.tremplin.planGap(owner, appId);
    expect(calls.map((c) => c.name)).toEqual(['gap_get_gap', 'gap_plan_missing_skills']);
  });

  it('answers gap_pending (not an error) while Tremplin analyses, and keeps the posting for the retry', async () => {
    await link();
    await svc.jobs.matchApplication(owner, appId);
    gapStatus = 'pending';
    const r = await svc.tremplin.planGap(owner, appId);
    expect(r.status).toBe('gap_pending');
    expect(r.tremplinPostingId).toBe('posting-123');
    expect(calls.map((c) => c.name)).not.toContain('gap_plan_missing_skills');
    gapStatus = 'ready';
    calls.length = 0;
    expect((await svc.tremplin.planGap(owner, appId)).status).toBe('proposed');
    expect(calls.map((c) => c.name)).toEqual(['gap_get_gap', 'gap_plan_missing_skills']);
    // A not-ready refusal from the plan call itself is also a pending state.
    gapPlan = 'not_ready';
    expect((await svc.tremplin.planGap(owner, appId)).status).toBe('gap_pending');
  });

  it("sends Tremplin's own missing skills when none of the names match, required and to-add first", async () => {
    await link();
    await svc.jobs.matchApplication(owner, appId);
    gapRows = 'renamed';
    const r = await svc.tremplin.planGap(owner, appId);
    expect(r.status).toBe('proposed');
    expect(r.skillsSent).toEqual(['Elixir', 'Kotlin avancé']);
    expect(r.message).toContain('Tremplin lists as missing');
  });

  it('reports a failed analysis and a gap with nothing left to add', async () => {
    await link();
    await svc.jobs.matchApplication(owner, appId);
    gapStatus = 'failed';
    await rejectsWith(svc.tremplin.planGap(owner, appId), 'provider_error');
    gapStatus = 'ready';
    gapRows = 'empty';
    await rejectsWith(svc.tremplin.planGap(owner, appId), 'validation_failed');
    expect(calls.map((c) => c.name)).not.toContain('gap_plan_missing_skills');
  });

  it('reports other Tremplin refusals as an error', async () => {
    await link();
    await svc.jobs.matchApplication(owner, appId);
    gapPlan = 'other';
    await rejectsWith(svc.tremplin.planGap(owner, appId), 'provider_error');
    // An open replanning says "in progress" but is not a pending analysis: it needs the user's answer in Tremplin.
    gapPlan = 'replan_open';
    await rejectsWith(svc.tremplin.planGap(owner, appId), 'conflict');
  });

  it('refuses a posting text that is too short for Tremplin', async () => {
    await link();
    const short = await svc.jobs.createApplication(owner, {
      candidateId: DEMO_CANDIDATE_ID,
      text: 'Backend Engineer\nCompany: Tiny Co\n\nRequirements\n- Terraform\n- Haskell\n',
    });
    await svc.jobs.matchApplication(owner, short.id);
    const e = await svc.tremplin.planGap(owner, short.id).then(
      () => null,
      (err: unknown) => err as DomainError,
    );
    expect(e).toBeInstanceOf(DomainError);
    expect(e!.code).toBe('validation_failed');
    expect(e!.message).toContain('too short');
    expect(calls).toHaveLength(0);
  });
});
