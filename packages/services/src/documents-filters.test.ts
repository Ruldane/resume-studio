/**
 * Documents drawer filters: type, status, application and career lens, with per-option counts. Synthetic demo data,
 * real PGlite. Filters are additive; the unfiltered list keeps its behaviour.
 */
import { randomBytes } from 'node:crypto';
import { type Db, documents } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { createLetterFromResume } from '@resume-studio/documents';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { applicationLabel, documentType } from './documents';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let db: Db;
let svc: Services;
let demo: Actor;
let appA: string;
let appB: string;
let masterId: string;
let tailoredA: string;
let letterA: string;
let tailoredB: string;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  db = h.db;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(db, { demoMode: true, storagePath: '' }, createMemoryStorage(), { secretBox: box });
  await seedDemo(db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;

  appA = (await svc.jobs.listApplications(demo, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  appB = (
    await svc.jobs.createApplication(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      text: 'Data Platform Engineer\nCompany: Example Retail Group\nRequirements\n- SQL\n- Python\n',
    })
  ).id;
  const master = (await svc.documents.findMaster(demo, DEMO_CANDIDATE_ID))!;
  masterId = master.id;
  const full = await svc.documents.get(demo, masterId);
  if (full.content.kind !== 'resume') throw new Error('master must be a resume');
  const resume = full.content;

  tailoredA = (
    await svc.documents.create(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      applicationId: appA,
      kind: 'resume',
      title: 'Tailored A',
      content: resume,
      baseDocumentId: masterId,
    })
  ).id;
  letterA = (
    await svc.documents.create(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      applicationId: appA,
      kind: 'letter',
      title: 'Letter A',
      content: createLetterFromResume(resume, { company: 'Synthetic Co' }),
    })
  ).id;
  tailoredB = (
    await svc.documents.create(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      applicationId: appB,
      kind: 'resume',
      title: 'Tailored B',
      content: resume,
      baseDocumentId: masterId,
    })
  ).id;
  await db.update(documents).set({ status: 'approved' }).where(eq(documents.id, letterA));
  // Deterministic recency: B newest, then A letter, then A tailored, then master.
  const t = (n: number) => new Date(Date.UTC(2026, 10, n));
  await db
    .update(documents)
    .set({ updatedAt: t(1) })
    .where(eq(documents.id, masterId));
  await db
    .update(documents)
    .set({ updatedAt: t(2) })
    .where(eq(documents.id, tailoredA));
  await db
    .update(documents)
    .set({ updatedAt: t(3) })
    .where(eq(documents.id, letterA));
  await db
    .update(documents)
    .set({ updatedAt: t(4) })
    .where(eq(documents.id, tailoredB));
}, 120_000);

afterAll(async () => {
  await close?.();
});

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('documents.list filters', () => {
  it('returns every document newest first with application context when unfiltered', async () => {
    const rows = await svc.documents.list(demo, { candidateId: DEMO_CANDIDATE_ID });
    expect(ids(rows)).toEqual([tailoredB, letterA, tailoredA, masterId]);
    const b = rows[0]!;
    expect(b.jobTitle).toBe('Data Platform Engineer');
    expect(b.company).toBe('Example Retail Group');
    expect(applicationLabel(b)).toBe('Data Platform Engineer @ Example Retail Group');
    expect(rows[3]!.applicationId).toBeNull();
    expect(applicationLabel(rows[3]!)).toBeNull();
  });

  it('filters by type, status, application and lens', async () => {
    const c = DEMO_CANDIDATE_ID;
    expect(ids(await svc.documents.list(demo, { candidateId: c, type: 'master' }))).toEqual([masterId]);
    expect(ids(await svc.documents.list(demo, { candidateId: c, type: 'tailored' }))).toEqual([
      tailoredB,
      tailoredA,
    ]);
    expect(ids(await svc.documents.list(demo, { candidateId: c, type: 'letter' }))).toEqual([letterA]);
    expect(ids(await svc.documents.list(demo, { candidateId: c, status: 'approved' }))).toEqual([letterA]);
    expect(ids(await svc.documents.list(demo, { candidateId: c, applicationId: appA }))).toEqual([
      letterA,
      tailoredA,
    ]);
    expect(
      ids(await svc.documents.list(demo, { candidateId: c, applicationId: appA, type: 'tailored' })),
    ).toEqual([tailoredA]);
    const profileId = (await svc.jobs.getApplication(demo, appA)).primaryProfileId!;
    const lens = await svc.documents.list(demo, { candidateId: c, profileId });
    expect(ids(lens)).toContain(tailoredA);
    expect(ids(lens)).not.toContain(masterId);
    expect(ids(await svc.documents.list(demo, { candidateId: c, status: 'archived' }))).toEqual([]);
  });

  it('classifies documents', () => {
    expect(documentType({ kind: 'resume', isMaster: true })).toBe('master');
    expect(documentType({ kind: 'resume', isMaster: false })).toBe('tailored');
    expect(documentType({ kind: 'letter', isMaster: false })).toBe('letter');
  });
});

describe('documents.browse facets', () => {
  it('counts every option and keeps the full total', async () => {
    const r = await svc.documents.browse(demo, { candidateId: DEMO_CANDIDATE_ID });
    expect(r.total).toBe(4);
    expect(r.items).toHaveLength(4);
    expect(r.facets.type).toEqual({ master: 1, tailored: 2, letter: 1 });
    expect(r.facets.status).toEqual({ draft: 3, approved: 1, archived: 0 });
    const byId = Object.fromEntries(r.facets.applications.map((a) => [a.id, a]));
    expect(byId[appA]?.count).toBe(2);
    expect(byId[appB]?.count).toBe(1);
    expect(byId[appB]?.label).toBe('Data Platform Engineer @ Example Retail Group');
    expect(r.facets.lenses.reduce((n, l) => n + l.count, 0)).toBe(3);
  });

  it('counts each facet against the other active filters', async () => {
    const r = await svc.documents.browse(demo, { candidateId: DEMO_CANDIDATE_ID, applicationId: appA });
    expect(ids(r.items)).toEqual([letterA, tailoredA]);
    expect(r.total).toBe(4);
    expect(r.facets.type).toEqual({ master: 0, tailored: 1, letter: 1 });
    expect(r.facets.status).toEqual({ draft: 1, approved: 1, archived: 0 });
    // The application facet ignores its own selection so other applications stay selectable.
    expect(r.facets.applications.find((a) => a.id === appB)?.count).toBe(1);
  });

  it('keeps a selected option with zero matches and returns an empty list for impossible combinations', async () => {
    const r = await svc.documents.browse(demo, {
      candidateId: DEMO_CANDIDATE_ID,
      applicationId: appB,
      type: 'letter',
    });
    expect(r.items).toEqual([]);
    expect(r.facets.applications.find((a) => a.id === appB)?.count).toBe(0);
    expect(r.facets.type.letter).toBe(0);
  });

  it('does not leak documents across candidates', async () => {
    const other = await svc.documents.browse(demo, { candidateId: DEMO_CANDIDATE_B_ID });
    expect(ids(other.items)).not.toContain(tailoredA);
    expect(other.facets.applications.find((a) => a.id === appA)).toBeUndefined();
    expect(other.items.every((d) => d.candidateId === DEMO_CANDIDATE_B_ID)).toBe(true);
  });
});
