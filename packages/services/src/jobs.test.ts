import { evidenceClaims } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { createJobService, type FetchedPage } from './jobs';
import { seedDemo } from './seed';
import { JOB_TEXT as DEMO_JOB_TEXT, seedDemoJobs } from './seed-jobs';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let demo: Actor;
let db: Services['db'];

const JOB = `Applied AI Engineer
Company: Lumenvale Analytics
Location: Remote (EU time zones)
Salary: €85,000 – €105,000 per year

About Lumenvale Analytics
We build retrieval-based assistants for synthetic customers.

What you will do
- Design and ship retrieval-augmented generation (RAG) services

Requirements
- Strong Python skills
- Experience with RAG pipelines
- Kubernetes in production
- Production LLM evaluation experience
- PostgreSQL
- Docker

Nice to have
- Experience with FastAPI

Visa sponsorship is not available for this role.
`;

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

type ClaimSeed = {
  entityKey: string;
  entityLabel: string;
  valueText: string;
  assertionStatus?: string;
  verification?: string;
};

async function addClaims(candidateId: string, claims: ClaimSeed[]) {
  const ids: string[] = [];
  for (const c of claims) {
    const [row] = await db
      .insert(evidenceClaims)
      .values({
        workspaceId: demo.workspaceId,
        candidateId,
        entityKey: c.entityKey,
        entityLabel: c.entityLabel,
        predicate: 'used_skill',
        value: { text: c.valueText },
        valueText: c.valueText,
        assertionStatus: c.assertionStatus ?? 'confirmed',
        verification: c.verification ?? 'candidate_attested',
      })
      .returning({ id: evidenceClaims.id });
    ids.push(row!.id);
  }
  return ids;
}

const gradeOf = (view: Awaited<ReturnType<Services['jobs']['getMatches']>>, canonical: string) =>
  view.items.find((i) => i.requirement.canonical === canonical)?.match?.grade;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  db = h.db;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('job import', () => {
  it('creates a job from pasted text with exact requirement spans and priority evidence', async () => {
    const v = await svc.jobs.createFromText(demo, { text: JOB });
    expect(v.job.title).toBe('Applied AI Engineer');
    expect(v.job.company).toBe('Lumenvale Analytics');
    expect(v.snapshot.inputKind).toBe('paste');
    expect(v.snapshot.textHash).toMatch(/^[0-9a-f]{64}$/);
    expect(v.job.currentSnapshotId).toBe(v.snapshot.id);
    const text = v.snapshot.normalizedText;
    const reqs = v.requirements;
    expect(reqs.length).toBeGreaterThanOrEqual(6);
    for (const r of reqs.filter((r) => r.spanStart !== null)) {
      expect(text.slice(r.spanStart!, r.spanEnd!)).toBe(r.phrase);
    }
    const k8s = reqs.find((r) => r.canonical === 'Kubernetes')!;
    expect(k8s.priority).toBe('must');
    expect(k8s.priorityEvidence).toContain('Requirements');
    expect(reqs.find((r) => r.canonical === 'FastAPI')!.priority).toBe('preferred');
    const extracted = v.snapshot.extracted as { fields: { salary: { value: { min: number } } } };
    expect(extracted.fields.salary.value.min).toBe(85000);
  });

  it('rejects empty input', async () => {
    await rejectsWith(svc.jobs.createFromText(demo, { text: '   ' }), 'validation_failed');
  });

  it('imports a URL via an injected fetcher, snapshots readable text only and de-duplicates by content hash', async () => {
    const html = `<html><head><title>Applied AI Engineer</title></head><body><script>alert(1)</script><main><h1>Applied AI Engineer</h1><h2>Requirements</h2><ul><li>Python</li><li>Kubernetes</li></ul></main></body></html>`;
    let calls = 0;
    const fetchPage = async (): Promise<FetchedPage> => {
      calls++;
      return {
        finalUrl: 'https://jobs.example.test/roles/42?utm_source=x#top',
        status: 200,
        contentType: 'text/html',
        body: html,
      };
    };
    const jobs = createJobService(db, { fetchPage });
    const a = await jobs.createFromUrl(demo, { url: 'https://jobs.example.test/roles/42' });
    expect(a.job.canonicalUrl).toBe('https://jobs.example.test/roles/42');
    expect(a.snapshot.inputKind).toBe('url');
    expect(a.snapshot.normalizedText).not.toContain('alert(1)');
    expect(a.snapshot.normalizedText).not.toContain('<');
    expect(a.requirements.map((r) => r.canonical)).toEqual(expect.arrayContaining(['Python', 'Kubernetes']));
    const b = await jobs.createFromUrl(demo, { url: 'https://jobs.example.test/roles/42' });
    expect(b.job.id).toBe(a.job.id);
    expect(b.snapshot.id).toBe(a.snapshot.id);
    expect(calls).toBe(2);
  });

  it('adds a new immutable snapshot when the page changed, leaving the old one intact', async () => {
    let body = '<main><h1>Backend Engineer</h1><h2>Requirements</h2><ul><li>Go</li></ul></main>';
    const jobs = createJobService(db, {
      fetchPage: async () => ({
        finalUrl: 'https://jobs.example.test/roles/7',
        status: 200,
        contentType: 'text/html',
        body,
      }),
    });
    const first = await jobs.createFromUrl(demo, { url: 'https://jobs.example.test/roles/7' });
    body = '<main><h1>Backend Engineer</h1><h2>Requirements</h2><ul><li>Go</li><li>Kafka</li></ul></main>';
    const second = await jobs.createFromUrl(demo, { url: 'https://jobs.example.test/roles/7' });
    expect(second.job.id).toBe(first.job.id);
    expect(second.snapshot.id).not.toBe(first.snapshot.id);
    const reread = await jobs.get(demo, first.job.id);
    expect(reread.snapshot.id).toBe(second.snapshot.id);
    const old = await jobs.get(demo, first.job.id, { snapshotId: first.snapshot.id });
    expect(old.requirements.map((r) => r.canonical)).not.toContain('Kafka');
  });

  it('blocks private/unsafe URLs without any network access', async () => {
    const jobs = createJobService(db, {
      fetchOptions: { resolver: async () => [{ address: '10.0.0.5', family: 4 }] },
    });
    await rejectsWith(jobs.createFromUrl(demo, { url: 'http://localhost/secret' }), 'validation_failed');
    await rejectsWith(
      jobs.createFromUrl(demo, { url: 'https://internal.example.test/x?token=abc' }),
      'validation_failed',
    );
    await rejectsWith(jobs.createFromUrl(demo, { url: 'file:///etc/passwd' }), 'validation_failed');
  });

  it('refuses pages that return an error status', async () => {
    const jobs = createJobService(db, {
      fetchPage: async () => ({
        finalUrl: 'https://jobs.example.test/gone',
        status: 404,
        contentType: 'text/html',
        body: 'nope',
      }),
    });
    await rejectsWith(jobs.createFromUrl(demo, { url: 'https://jobs.example.test/gone' }), 'unavailable');
  });

  it('stores company research from the job page only and accepts a user note', async () => {
    const v = await svc.jobs.createFromText(demo, { text: JOB });
    expect(v.companyResearch.length).toBe(1);
    expect(v.companyResearch[0]!.sourceType).toBe('employer_stated');
    expect(v.companyResearch[0]!.excerpt).toContain('retrieval-based assistants');
    await svc.jobs.addCompanyNote(demo, v.job.id, { note: 'Heard they are growing the EU team.' });
    const again = await svc.jobs.get(demo, v.job.id);
    expect(again.companyResearch.length).toBe(2);
  });
});

describe('requirement editing', () => {
  it('edits priority, text and adds/deletes requirements', async () => {
    const v = await svc.jobs.createFromText(demo, { text: JOB });
    const docker = v.requirements.find((r) => r.canonical === 'Docker')!;
    const up = await svc.jobs.updateRequirement(demo, docker.id, {
      priority: 'other',
      overrideReason: 'Boilerplate',
    });
    expect(up).toMatchObject({ priority: 'other', weight: 1, overrideReason: 'Boilerplate' });
    const edited = await svc.jobs.updateRequirement(demo, docker.id, {
      phrase: 'Container tooling (Docker)',
    });
    expect(edited.phrase).toBe('Container tooling (Docker)');
    expect(edited.spanStart).toBeNull();
    const added = await svc.jobs.addRequirement(demo, v.job.id, {
      phrase: 'Kubernetes in production',
      priority: 'preferred',
    });
    expect(added.spanStart).not.toBeNull();
    expect(v.snapshot.normalizedText.slice(added.spanStart!, added.spanEnd!)).toBe(
      'Kubernetes in production',
    );
    expect(added.weight).toBe(2);
    await svc.jobs.deleteRequirement(demo, docker.id);
    const after = await svc.jobs.get(demo, v.job.id);
    expect(after.requirements.find((r) => r.id === docker.id)).toBeUndefined();
  });

  it('requires write access', async () => {
    const v = await svc.jobs.createFromText(demo, { text: JOB });
    const viewer: Actor = { ...demo, role: 'viewer' };
    await rejectsWith(
      svc.jobs.updateRequirement(viewer, v.requirements[0]!.id, { priority: 'other' }),
      'forbidden',
    );
    await rejectsWith(svc.jobs.createFromText(viewer, { text: JOB }), 'forbidden');
  });
});

describe('applications and matching', () => {
  let alpha: string;
  let beta: string;
  let alphaProfile: string;

  beforeAll(async () => {
    alpha = (await svc.candidates.create(demo, { displayName: 'Alpha Candidate' })).id;
    beta = (await svc.candidates.create(demo, { displayName: 'Alpha Candidate-B' })).id;
    alphaProfile = (await svc.candidates.listProfiles(demo, alpha))[0]!.id;
  });

  it('creates an application from pasted job text against a profile and lists per candidate', async () => {
    const app = await svc.jobs.createApplication(demo, { candidateId: alpha, text: JOB });
    expect(app.status).toBe('saved');
    expect(app.primaryProfileId).toBe(alphaProfile);
    const list = await svc.jobs.listApplications(demo, { candidateId: alpha });
    expect(list.map((a) => a.id)).toContain(app.id);
    expect(list[0]).toMatchObject({ jobTitle: 'Applied AI Engineer', company: 'Lumenvale Analytics' });
    expect((await svc.jobs.listApplications(demo, { candidateId: beta })).length).toBe(0);
    await rejectsWith(
      svc.jobs.createApplication(demo, { candidateId: beta, text: JOB, profileId: alphaProfile }),
      'not_found',
    );
  });

  it('grades requirements from only that candidate claims: direct / partial / unknown / conflicting', async () => {
    const [py, rag, llm, pg, dockerDisputed] = await addClaims(alpha, [
      {
        entityKey: 'exp:harbourline',
        entityLabel: 'Harbourline',
        valueText: 'Built Python services for order processing',
      },
      {
        entityKey: 'exp:harbourline',
        entityLabel: 'Harbourline',
        valueText: 'Designed a RAG pipeline over support articles',
      },
      {
        entityKey: 'project:quarry',
        entityLabel: 'Quarry',
        valueText: 'Wrote an LLM evaluation harness for a side project',
      },
      {
        entityKey: 'exp:harbourline',
        entityLabel: 'Harbourline',
        valueText: 'Worked with PostgreSQL',
        assertionStatus: 'proposed',
        verification: 'inferred',
      },
      {
        entityKey: 'exp:harbourline',
        entityLabel: 'Harbourline',
        valueText: 'Containerised services with Docker',
        assertionStatus: 'disputed',
      },
    ]);
    // Candidate B has Kubernetes, but it must never reach Alpha's matches (A03).
    const [betaK8s] = await addClaims(beta, [
      { entityKey: 'exp:other', entityLabel: 'Other Co', valueText: 'Ran production Kubernetes clusters' },
    ]);

    const app = await svc.jobs.createApplication(demo, { candidateId: alpha, text: JOB });
    const run = await svc.jobs.matchApplication(demo, app.id);
    const view = await svc.jobs.getMatches(demo, app.id);
    expect(run.matched).toBe(view.items.length);

    expect(gradeOf(view, 'Python')).toBe('direct');
    expect(gradeOf(view, 'Retrieval-augmented generation')).toBe('direct');
    expect(gradeOf(view, 'LLM evaluation')).toBe('partial');
    expect(gradeOf(view, 'PostgreSQL')).toBe('unknown');
    expect(gradeOf(view, 'Docker')).toBe('conflicting');
    expect(gradeOf(view, 'Kubernetes')).not.toBe('direct');
    expect(gradeOf(view, 'Kubernetes')).toBe('unknown');

    const evidenceIds = view.items.flatMap((i) => i.match?.evidence.map((e) => e.claimId) ?? []);
    expect(evidenceIds).toEqual(expect.arrayContaining([py, rag, llm, pg, dockerDisputed]));
    expect(evidenceIds).not.toContain(betaK8s);

    const pyMatch = view.items.find((i) => i.requirement.canonical === 'Python')!.match!;
    expect(pyMatch.keywordState).toBe('exact');
    expect(pyMatch.rationale).toMatch(/Python/);
    expect(pyMatch.suggestedAction.action).toBe('include');
    const llmMatch = view.items.find((i) => i.requirement.canonical === 'LLM evaluation')!.match!;
    expect(llmMatch.suggestedAction.question).toMatch(/production/i);

    expect(view.alignment.metric).toBe('requirement_alignment');
    expect(view.alignment.value).not.toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/probab|ats score|pass rate/i);
    expect(view.ran).toBe(true);
    expect(view.stale).toBe(false);
  });

  it('is idempotent on re-run and only changes rows whose evidence changed', async () => {
    const app = await svc.jobs.createApplication(demo, { candidateId: alpha, text: JOB });
    await svc.jobs.matchApplication(demo, app.id);
    const first = await svc.jobs.getMatches(demo, app.id);
    await svc.jobs.matchApplication(demo, app.id);
    const second = await svc.jobs.getMatches(demo, app.id);
    expect(second.items.map((i) => i.match?.id)).toEqual(first.items.map((i) => i.match?.id));
    expect(second.items.length).toBe(first.items.length);

    await addClaims(alpha, [
      {
        entityKey: 'exp:harbourline',
        entityLabel: 'Harbourline',
        valueText: 'Operated Kubernetes clusters for the platform team',
      },
    ]);
    const stale = await svc.jobs.getMatches(demo, app.id);
    expect(stale.stale).toBe(true);
    await svc.jobs.matchApplication(demo, app.id);
    const third = await svc.jobs.getMatches(demo, app.id);
    expect(third.stale).toBe(false);
    expect(gradeOf(third, 'Kubernetes')).toBe('direct');
    const pyBefore = first.items.find((i) => i.requirement.canonical === 'Python')!.match!;
    const pyAfter = third.items.find((i) => i.requirement.canonical === 'Python')!.match!;
    expect(pyAfter.id).toBe(pyBefore.id);
  });

  it('grades missing only when absence is confirmed for that requirement', async () => {
    const empty = (await svc.candidates.create(demo, { displayName: 'Empty Evidence' })).id;
    const app = await svc.jobs.createApplication(demo, { candidateId: empty, text: JOB });
    await svc.jobs.matchApplication(demo, app.id);
    const view = await svc.jobs.getMatches(demo, app.id);
    expect(view.items.every((i) => i.match?.grade !== 'missing' && i.match?.grade !== 'direct')).toBe(true);
    const k8s = view.items.find((i) => i.requirement.canonical === 'Kubernetes')!.requirement.id;
    await svc.jobs.matchApplication(demo, app.id, { confirmedAbsentRequirementIds: [k8s] });
    const after = await svc.jobs.getMatches(demo, app.id);
    expect(after.items.find((i) => i.requirement.id === k8s)!.match!.grade).toBe('missing');
  });

  it('shows N/A alignment and coverage when nothing is assessable', async () => {
    const empty = (await svc.candidates.create(demo, { displayName: 'No Claims Yet' })).id;
    const app = await svc.jobs.createApplication(demo, { candidateId: empty, text: JOB });
    const before = await svc.jobs.getMatches(demo, app.id);
    expect(before.ran).toBe(false);
    await svc.jobs.matchApplication(demo, app.id);
    const view = await svc.jobs.getMatches(demo, app.id);
    expect(view.alignment.value).toBeNull();
    expect(view.alignment.display).toBe('N/A');
    expect(view.coverage?.display ?? 'N/A').toBe('N/A');
  });

  it('is invisible to a candidate-scoped actor of another candidate', async () => {
    const app = await svc.jobs.createApplication(demo, { candidateId: alpha, text: JOB });
    const scoped: Actor = { ...demo, candidateScope: [beta] };
    await rejectsWith(svc.jobs.getApplication(scoped, app.id), 'not_found');
    await rejectsWith(svc.jobs.matchApplication(scoped, app.id), 'not_found');
    await rejectsWith(svc.jobs.listApplications(scoped, { candidateId: alpha }), 'not_found');
  });

  it('selects candidate context from confirmed usable claims ranked by matched requirements', async () => {
    const who = (await svc.candidates.create(demo, { displayName: 'Context Candidate' })).id;
    const [pyId, , proposedId] = await addClaims(who, [
      { entityKey: 'exp:a', entityLabel: 'A Co', valueText: 'Built Python services' },
      { entityKey: 'exp:a', entityLabel: 'A Co', valueText: 'Organised the team offsite' },
      {
        entityKey: 'exp:a',
        entityLabel: 'A Co',
        valueText: 'Used Kubernetes',
        assertionStatus: 'proposed',
        verification: 'inferred',
      },
    ]);
    const app = await svc.jobs.createApplication(demo, { candidateId: who, text: JOB });
    await svc.jobs.matchApplication(demo, app.id);
    const ctx = await svc.jobs.candidateContext(demo, app.id);
    const ids = ctx.claims.map((c) => c.id);
    expect(ids[0]).toBe(pyId);
    expect(ids).not.toContain(proposedId);
    expect(ctx.claims[0]!.matchedRequirementIds.length).toBeGreaterThan(0);
    expect(ctx.profile?.id).toBe(app.primaryProfileId);
    expect(ctx.claims.every((c) => c.assertionStatus === 'confirmed')).toBe(true);
  });

  it('updates status with optimistic revision and rejects invalid statuses', async () => {
    const app = await svc.jobs.createApplication(demo, { candidateId: alpha, text: JOB });
    const next = await svc.jobs.setApplicationStatus(demo, app.id, {
      status: 'drafting',
      revision: app.revision,
    });
    expect(next.status).toBe('drafting');
    await rejectsWith(
      svc.jobs.setApplicationStatus(demo, app.id, { status: 'drafting', revision: app.revision }),
      'stale_revision',
    );
    await expect(
      svc.jobs.setApplicationStatus(demo, app.id, { status: 'nonsense' as never, revision: next.revision }),
    ).rejects.toThrow();
  });
});

describe('demo job seed', () => {
  it('seeds a clearly fictional posting and an application for demo candidate A, idempotently', async () => {
    const r1 = await seedDemoJobs(db, demo.workspaceId);
    const r2 = await seedDemoJobs(db, demo.workspaceId);
    expect(r2.applicationId).toBe(r1.applicationId);
    const app = await svc.jobs.getApplication(demo, r1.applicationId);
    expect(app.candidateId).toBe(DEMO_CANDIDATE_ID);
    const jv = await svc.jobs.get(demo, app.jobId);
    expect(jv.job.title).toBe('Applied AI Engineer');
    expect(DEMO_JOB_TEXT).toMatch(/fictional/i);
    const canon = jv.requirements.map((r) => r.canonical);
    expect(canon).toEqual(
      expect.arrayContaining(['Python', 'Retrieval-augmented generation', 'Kubernetes', 'LLM evaluation']),
    );
    const fields = (jv.snapshot.extracted as { fields: { workAuthorization: unknown } }).fields;
    expect(fields.workAuthorization).not.toBeNull();
  });
});
