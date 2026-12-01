import {
  answerVersions,
  applicationPackets,
  applications,
  artifacts,
  documents,
  documentVersions,
  jobSnapshots,
  questions,
} from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { createLetterFromResume } from '@resume-studio/documents';
import { DomainError, type ResumeDocument } from '@resume-studio/domain';
import { buildDemoResume } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// Synthetic data only: fictional candidate, employers and texts.
let close: () => Promise<void>;
let svc: Services;
let owner: Actor;

async function codeOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
}, 120_000);
afterAll(async () => {
  await close?.();
});

const JOB = `Platform Engineer
Company: Lumenvale Analytics
Location: Remote (EU time zones)
Contract: Full-time
Seniority: Senior

What you will do
- Design and ship retrieval services
- Operate the deployment pipeline
- Review code and mentor engineers

Requirements
- Strong Python skills
- Kubernetes in production
- Docker

Nice to have
- Experience with FastAPI
`;

describe('offer card', () => {
  let cand: string;
  let appId: string;
  let expId: string;

  beforeAll(async () => {
    cand = (await svc.candidates.create(owner, { displayName: 'Card Tester' })).id;
    const p = await svc.profile.addEntry(owner, cand, 'experience', 0, {
      company: 'Harbourline Systems Ltd',
      title: 'Platform Engineer',
      start: '2020-01',
      current: true,
      bullets: [],
      skills: [],
    });
    expId = p.profile.experience[0]!.id;
    await svc.profile.addEntry(owner, cand, 'skills', p.revision, { name: 'Python', usedIn: [expId] });
    await svc.evidence.importText(owner, cand, {
      title: 'Old CV',
      text: 'Skills\nTools: Docker, Terraform\n',
    });
    appId = (await svc.jobs.createApplication(owner, { candidateId: cand, text: JOB })).id;
  });

  it('shows the facts, the posting link state and a summary labelled as coming from the posting', async () => {
    const card = await svc.applicationInsight.offerCard(owner, appId);
    expect(card.company).toBe('Lumenvale Analytics');
    expect(card.title).toBe('Platform Engineer');
    expect(card.posting).toMatchObject({ kind: 'pasted', url: null });
    expect(card.facts.workMode).toBe('Remote');
    expect(card.facts.contract?.toLowerCase()).toContain('full');
    expect(card.facts.seniority?.toLowerCase()).toContain('senior');
    expect(card.summary.label).toBe('From the posting text');
    expect(card.summary.responsibilities.length).toBeGreaterThan(0);
    expect(card.summary.counts.total).toBe(card.matrix.rows.length);
  });

  it('only turns http(s) source URLs into links', async () => {
    const view = await svc.jobs.get(owner, (await svc.jobs.getApplication(owner, appId)).jobId);
    await svc.db
      .update(jobSnapshots)
      .set({ sourceUrl: 'https://careers.example.org/jobs/1' })
      .where(eq(jobSnapshots.id, view.snapshot.id));
    expect((await svc.applicationInsight.offerCard(owner, appId)).posting).toMatchObject({
      kind: 'link',
      url: 'https://careers.example.org/jobs/1',
      host: 'careers.example.org',
    });
    await svc.db
      .update(jobSnapshots)
      .set({ sourceUrl: 'javascript:alert(1)' })
      .where(eq(jobSnapshots.id, view.snapshot.id));
    expect((await svc.applicationInsight.offerCard(owner, appId)).posting.kind).toBe('pasted');
  });

  it('asks to run matching first, then grades each requirement from the evidence', async () => {
    const before = await svc.applicationInsight.offerCard(owner, appId);
    expect(before.matrix.ran).toBe(false);
    expect(before.matrix.rows.every((r) => r.status === 'not_matched')).toBe(true);
    expect(before.matrix.rows[0]!.action).toEqual({ kind: 'run_matching' });

    await svc.jobs.matchApplication(owner, appId);
    const card = await svc.applicationInsight.offerCard(owner, appId);
    const by = (re: RegExp) => card.matrix.rows.find((r) => re.test(r.phrase))!;

    const python = by(/python/i);
    expect(python.status).toBe('have_confirmed');
    expect(python.statusLabel).toBe('Have — confirmed evidence');
    expect(python.priority).toBe('must');
    expect(python.evidence[0]!.sources.map((s) => s.kind)).toContain('manual_entry');

    const docker = by(/docker/i);
    expect(docker.status).toBe('have_unconfirmed');
    expect(docker.action).toMatchObject({ kind: 'confirm' });
    expect((docker.action as { href: string }).href).toBe(
      `/candidates/${cand}/evidence?claim=${docker.evidence[0]!.claimId}`,
    );

    const k8s = by(/kubernetes/i);
    expect(k8s.status).toBe('missing');
    expect(k8s.missingKind).toBe('no_evidence');
    expect(k8s.action).toMatchObject({ kind: 'add_skill' });

    const fastapi = by(/fastapi/i);
    expect(fastapi.priority).toBe('nice');
    // Must-haves come first.
    const firstNice = card.matrix.rows.findIndex((r) => r.priority === 'nice');
    expect(card.matrix.rows.slice(firstNice).every((r) => r.priority === 'nice')).toBe(true);
    expect(fastapi.status).toBe('partial'); // related to Python, not the same skill
    expect(card.matrix.counts.missing).toBe(1);
  });

  it('adds a skill the user states through the Profile, confirmed like any Profile edit, then re-matches', async () => {
    const card = await svc.applicationInsight.offerCard(owner, appId);
    const k8s = card.matrix.rows.find((r) => /kubernetes/i.test(r.phrase))!;
    const out = await svc.applicationInsight.addSkill(owner, appId, k8s.requirementId, {
      name: 'Kubernetes',
      experienceId: expId,
      how: 'Ran the production clusters for the deployment pipeline',
    });
    expect(out.rematched).toBe(true);
    const after = out.card.matrix.rows.find((r) => r.requirementId === k8s.requirementId)!;
    expect(after.status).toBe('have_confirmed');

    const prof = await svc.profile.get(owner, cand);
    const skill = prof.profile.skills.find((s) => s.name === 'Kubernetes')!;
    expect(skill.usedIn).toEqual([expId]);
    expect(prof.profile.experience[0]!.bullets).toContain(
      'Ran the production clusters for the deployment pipeline',
    );
    const claims = (await svc.evidence.listClaims(owner, cand, { merged: false })).items;
    const claim = claims.find((c) => c.predicate === 'used_skill' && c.valueText === 'Kubernetes')!;
    expect(claim).toMatchObject({ assertionStatus: 'confirmed', verification: 'candidate_attested' });

    // Adding the same skill again updates it instead of creating a second entry.
    await svc.applicationInsight.addSkill(owner, appId, k8s.requirementId, { name: 'kubernetes', years: 3 });
    const again = await svc.profile.get(owner, cand);
    expect(again.profile.skills.filter((s) => /kubernetes/i.test(s.name))).toHaveLength(1);
    expect(again.profile.skills.find((s) => /kubernetes/i.test(s.name))!.years).toBe(3);
  });

  it('rejects a description without an experience entry, unknown requirements and viewers', async () => {
    const card = await svc.applicationInsight.offerCard(owner, appId);
    const req = card.matrix.rows[0]!.requirementId;
    expect(
      await codeOf(svc.applicationInsight.addSkill(owner, appId, req, { name: 'X', how: 'Did it' })),
    ).toBe('validation_failed');
    expect(
      await codeOf(
        svc.applicationInsight.addSkill(owner, appId, '00000000-0000-4000-8000-000000000999', { name: 'X' }),
      ),
    ).toBe('not_found');
    expect(
      await codeOf(
        svc.applicationInsight.addSkill({ ...owner, role: 'viewer' }, appId, req, { name: 'Terraform' }),
      ),
    ).toBe('forbidden');
  });

  it('never reads another candidate: a requirement of one application is not valid for another candidate', async () => {
    const other = (await svc.candidates.create(owner, { displayName: 'Other Tester' })).id;
    const otherApp = (await svc.jobs.createApplication(owner, { candidateId: other, text: JOB })).id;
    const card = await svc.applicationInsight.offerCard(owner, appId);
    const req = card.matrix.rows[0]!.requirementId;
    expect(await codeOf(svc.applicationInsight.addSkill(owner, otherApp, req, { name: 'Rust' }))).toBe(
      'not_found',
    );
    expect((await svc.profile.get(owner, other)).profile.skills).toHaveLength(0);
  });
});

describe('employer story ledger', () => {
  let cand: string;
  let appA: string;
  let appA2: string;
  let appB: string;
  const t = (d: number) => new Date(Date.UTC(2026, 10, d));

  async function approve(
    documentId: string,
    candidateId: string,
    content: unknown,
    _unused: number,
    at: Date,
  ) {
    const existing = await svc.db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    const versionNumber = Math.max(0, ...existing.map((x) => x.versionNumber)) + 1;
    const [v] = await svc.db
      .insert(documentVersions)
      .values({
        workspaceId: owner.workspaceId,
        candidateId,
        documentId,
        versionNumber,
        reason: 'Approved',
        content,
        contentHash: `hash-${documentId.slice(0, 8)}-${versionNumber}`,
        policyVersion: 'test',
        createdAt: at,
      })
      .returning();
    await svc.db
      .update(documents)
      .set({ status: 'approved', approvedVersionId: v!.id, draftHash: v!.contentHash })
      .where(eq(documents.id, documentId));
    return v!;
  }

  const resumeWith = (start: { year: number; month: number }, summary: string): ResumeDocument => {
    const r = structuredClone(buildDemoResume());
    r.candidateId = cand;
    r.summary[0]!.text = summary;
    const exp = r.sections.flatMap((s) => s.entries).find((e) => e.kind === 'experience')!;
    exp.start = { precision: 'month', ...start };
    return r;
  };

  beforeAll(async () => {
    cand = (await svc.candidates.create(owner, { displayName: 'Ledger Tester' })).id;
    const mk = async (company: string, title: string) =>
      (
        await svc.jobs.createApplication(owner, {
          candidateId: cand,
          text: `${title}\nRequirements\n- Python\n`,
          title,
          company,
        })
      ).id;
    appA = await mk('Fictional Alpha Ltd', 'Engineer');
    appA2 = await mk('fictional alpha ltd', 'Lead Engineer');
    appB = await mk('Fictional Beta Ltd', 'Engineer');
    await svc.db
      .update(applications)
      .set({ status: 'applied', appliedAt: t(3) })
      .where(eq(applications.id, appA));

    const entryOf = (r: ResumeDocument) =>
      r.sections.flatMap((s) => s.entries).find((e) => e.kind === 'experience')!;
    const resumeA = resumeWith({ year: 2019, month: 4 }, 'Engineer with 6 years of experience in platforms.');
    const resumeB = resumeWith(
      { year: 2020, month: 9 },
      'Engineer with 11 years of experience in platforms.',
    );
    expect(entryOf(resumeA).organization).toBeTruthy();

    const mkDoc = async (applicationId: string, kind: 'resume' | 'letter', title: string, content: unknown) =>
      (
        await svc.documents.create(owner, {
          candidateId: cand,
          applicationId,
          kind,
          title,
          content: content as never,
        })
      ).id;

    const docA = await mkDoc(appA, 'resume', 'Resume Alpha', resumeA);
    const docB = await mkDoc(appB, 'resume', 'Resume Beta', resumeB);
    const letterBase = createLetterFromResume(resumeA, { company: 'Fictional Alpha Ltd' });
    const letterA = await mkDoc(appA, 'letter', 'Letter Alpha', letterBase);
    await mkDoc(appA2, 'resume', 'Draft only', resumeA); // never approved: listed as draft, not "sent"

    await approve(docA, cand, resumeA, 1, t(4));
    await approve(docB, cand, resumeB, 1, t(5));
    await approve(
      letterA,
      cand,
      { ...letterBase, body: [{ ...letterBase.body[0]!, text: 'I would love to join Alpha.' }] },
      2,
      t(6),
    );
    await svc.db.insert(artifacts).values({
      workspaceId: owner.workspaceId,
      candidateId: cand,
      documentId: docA,
      documentVersionId: (await svc.db.select().from(documents).where(eq(documents.id, docA)))[0]!
        .approvedVersionId,
      fileType: 'pdf',
      filename: 'resume-alpha.pdf',
      checksum: 'c'.repeat(64),
      contentHash: 'h',
      rendererVersion: 'test',
      storageKey: 'k',
      sizeBytes: 10,
      approval: 'final',
    });

    // Approved answers; the second application to Alpha and Beta give conflicting facts.
    const answer = async (applicationId: string, text: string, answerText: string, position: number) => {
      const [q] = await svc.db
        .insert(questions)
        .values({
          workspaceId: owner.workspaceId,
          candidateId: cand,
          applicationId,
          originalText: text,
          type: 'text',
          position,
        })
        .returning();
      await svc.db.insert(answerVersions).values({
        workspaceId: owner.workspaceId,
        candidateId: cand,
        questionId: q!.id,
        revision: 1,
        value: answerText,
        status: 'approved',
        contextHash: 'x',
        approvedAt: t(7),
      });
      await svc.db.insert(answerVersions).values({
        workspaceId: owner.workspaceId,
        candidateId: cand,
        questionId: q!.id,
        revision: 2,
        value: `${answerText} (superseded draft)`,
        status: 'draft',
        contextHash: 'x',
      });
    };
    await answer(appA, 'What is your notice period?', 'My notice period is one month.', 1);
    await answer(appB, 'What is your notice period?', 'Three months.', 1);
    await answer(appA, 'What are your salary expectations?', '80,000 EUR per year.', 2);
    await answer(appB, 'What are your salary expectations?', '110,000 EUR per year.', 2);
    await answer(
      appA,
      'Why do you want to join us?',
      'Because of your reliable payments infrastructure and engineering culture at scale.',
      3,
    );
    await answer(
      appA2,
      'Why do you want to join us?',
      'The office is close to the family home we recently bought in town.',
      3,
    );

    await svc.db.insert(applicationPackets).values({
      workspaceId: owner.workspaceId,
      candidateId: cand,
      applicationId: appA,
      version: 1,
      filename: 'alpha-packet.zip',
      storageKey: 'p',
      checksum: 'd'.repeat(64),
      sizeBytes: 1234,
      manifest: {},
    });
  });

  it('groups applications by employer case-insensitively and lists what was approved, exported and packaged', async () => {
    const l = await svc.applicationInsight.employerLedger(owner, cand, 'FICTIONAL ALPHA LTD');
    expect(l.company).toBe('Fictional Alpha Ltd'); // tie: the oldest application's spelling
    expect(l.applications.map((a) => a.id).sort()).toEqual([appA, appA2].sort());
    expect(l.applications.find((a) => a.id === appA)).toMatchObject({ status: 'applied' });

    const approved = l.documents.filter((d) => d.state === 'approved');
    expect(approved.map((d) => `${d.kind}:v${d.versionNumber}`).sort()).toEqual(['letter:v2', 'resume:v2']);
    const resume = approved.find((d) => d.kind === 'resume')!;
    expect(resume.approvedAt).toEqual(t(4));
    expect(resume.exports.map((e) => e.filename)).toEqual(['resume-alpha.pdf']);
    expect(resume.href).toMatch(/^\/documents\//);
    expect(approved.find((d) => d.kind === 'letter')!.letterText).toContain('I would love to join Alpha.');
    expect(l.documents.filter((d) => d.state === 'draft')).toHaveLength(1);

    // Only the approved revision of each answer counts.
    expect(l.answers.map((a) => a.answer)).toHaveLength(4);
    expect(l.answers.some((a) => /superseded draft/.test(a.answer))).toBe(false);
    expect(l.packets).toEqual([
      expect.objectContaining({ filename: 'alpha-packet.zip', checksumShort: 'd'.repeat(12) }),
    ]);
    expect(l.basis).toMatch(/never sends/);
  });

  it('raises contradiction alerts with both quotes and links', async () => {
    const l = await svc.applicationInsight.employerLedger(owner, cand, 'Fictional Alpha Ltd');
    const kinds = new Set(l.alerts.map((a) => a.kind));
    expect(kinds).toEqual(
      new Set(['role_dates', 'salary', 'availability', 'experience_years', 'motivation']),
    );
    for (const a of l.alerts) {
      expect(a.quotes).toHaveLength(2);
      for (const q of a.quotes) {
        expect(q.text.length).toBeGreaterThan(0);
        expect(q.href).toMatch(/^\/(applications|documents)\//);
      }
    }
    const salary = l.alerts.find((a) => a.kind === 'salary')!;
    expect(salary.quotes.map((q) => q.text).join(' ')).toMatch(/80,000.*110,000|110,000.*80,000/);
    // The motivation conflict only exists inside one employer.
    const motivation = l.alerts.find((a) => a.kind === 'motivation')!;
    expect(motivation.quotes.map((q) => q.applicationId).sort()).toEqual([appA, appA2].sort());
    const beta = await svc.applicationInsight.employerLedger(owner, cand, 'fictional beta ltd');
    expect(beta.alerts.some((a) => a.kind === 'motivation')).toBe(false);
    expect(beta.alerts.some((a) => a.kind === 'salary')).toBe(true); // Beta is one side of the salary conflict
  });

  it('is scoped: another candidate has an empty ledger and a foreign candidate id is not found', async () => {
    const other = (await svc.candidates.create(owner, { displayName: 'Nobody' })).id;
    const l = await svc.applicationInsight.employerLedger(owner, other, 'Fictional Alpha Ltd');
    expect(l.applications).toEqual([]);
    expect(l.documents).toEqual([]);
    expect(l.alerts).toEqual([]);
    expect(
      await codeOf(svc.applicationInsight.employerLedger(owner, '00000000-0000-4000-8000-000000000999', 'x')),
    ).toBe('not_found');
  });
});
