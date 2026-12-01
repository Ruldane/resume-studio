import {
  candidateSelfProfiles,
  claimSupports,
  evidenceClaims,
  sourceSnapshots,
  sourceSpans,
  sources,
} from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError, emptyProfileDocument } from '@resume-studio/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { applyProfileOps } from './profile';
import { deriveProfileFacts, renderProfileSource } from './profile-facts';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// All data in this file is synthetic ("Test Candidate", fictional organisations).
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
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
}, 120_000);
afterAll(async () => {
  await close?.();
});

const newCandidate = async (name = 'Test Candidate') =>
  (await svc.candidates.create(owner, { displayName: name })).id;

const profileClaims = (candidateId: string) =>
  svc.db
    .select()
    .from(evidenceClaims)
    .where(eq(evidenceClaims.candidateId, candidateId))
    .then((rows) => rows.filter((r) => (r.value as { origin?: string }).origin === 'profile'));

const EXP = {
  company: 'Fictional Systems Ltd',
  title: 'Platform Engineer',
  location: 'Testville',
  start: '2021-03',
  current: true,
  bullets: ['Built the internal deployment tool', 'Mentored two junior engineers'],
  skills: ['Python', 'Terraform'],
};

describe('profile document operations (pure)', () => {
  it('validates entries, dates and links', () => {
    const doc = emptyProfileDocument();
    const bad = (ops: Parameters<typeof applyProfileOps>[1]) => () => applyProfileOps(doc, ops);
    expect(
      bad([{ op: 'upsert', section: 'links', entry: { kind: 'github', url: 'javascript:alert(1)' } }]),
    ).toThrow(/http/i);
    expect(
      bad([{ op: 'upsert', section: 'links', entry: { kind: 'github', url: 'ftp://example.org' } }]),
    ).toThrow();
    expect(
      bad([{ op: 'upsert', section: 'experience', entry: { ...EXP, end: '2020-01', current: false } }]),
    ).toThrow(/before the start/);
    expect(bad([{ op: 'upsert', section: 'experience', entry: { ...EXP, end: '2022-01' } }])).toThrow(
      /no end date/,
    );
    expect(bad([{ op: 'upsert', section: 'experience', entry: { ...EXP, current: false } }])).toThrow(
      /end date/,
    );
    expect(
      bad([
        {
          op: 'upsert',
          section: 'skills',
          entry: { name: 'X', usedIn: ['6f1f3a4e-0000-4000-8000-000000000000'] },
        },
      ]),
    ).toThrow(/does not exist/);
  });

  it('assigns ids, reorders, patches and clears optional fields', () => {
    let ids = 0;
    const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
    const a = applyProfileOps(
      emptyProfileDocument(),
      [
        { op: 'upsert', section: 'languages', entry: { language: 'French', proficiency: 'native' } },
        { op: 'upsert', section: 'languages', entry: { language: 'English' } },
      ],
      newId,
    );
    const [fr, en] = a.doc.languages;
    expect(fr!.id).toMatch(/^0{8}-/);
    const b = applyProfileOps(
      a.doc,
      [
        { op: 'reorder', section: 'languages', ids: [en!.id, fr!.id] },
        { op: 'patch', section: 'languages', id: fr!.id, patch: { proficiency: null } },
      ],
      newId,
    );
    expect(b.doc.languages.map((l) => l.language)).toEqual(['English', 'French']);
    expect(b.doc.languages[1]!.proficiency).toBeUndefined();
    expect(() => applyProfileOps(b.doc, [{ op: 'reorder', section: 'languages', ids: [en!.id] }])).toThrow(
      /exactly once/,
    );
  });
});

describe('profile facts', () => {
  it('keeps the user spelling, adds the taxonomy canonical beside it and never claims the about text', () => {
    const { doc } = applyProfileOps(emptyProfileDocument(), [
      { op: 'header', header: { about: 'I would love to work with Kubernetes someday.' } },
      { op: 'upsert', section: 'skills', entry: { name: 'LangChain', level: 'advanced', years: 2 } },
      { op: 'upsert', section: 'skills', entry: { name: 'Obscure Internal Framework' } },
    ]);
    const facts = deriveProfileFacts(doc);
    const lc = facts.find((f) => f.valueText === 'LangChain')!;
    expect(lc.predicate).toBe('used_skill');
    expect(lc.value).toMatchObject({
      skill: 'LangChain',
      canonical: 'LangChain',
      level: 'advanced',
      years: 2,
    });
    expect(facts.find((f) => f.valueText === 'Obscure Internal Framework')!.value).not.toHaveProperty(
      'canonical',
    );
    expect(JSON.stringify(facts)).not.toMatch(/Kubernetes/); // the about text is not evidence
    const src = renderProfileSource(doc, { displayName: 'Test Candidate' });
    for (const s of doc.skills) {
      const span = src.spans.get(s.id)!;
      expect(src.text.slice(span.start, span.end)).toContain(s.name);
    }
  });
});

describe('profile service', () => {
  it('works for a brand-new candidate with no application, starting at revision 0', async () => {
    const id = await newCandidate();
    const v0 = await svc.profile.get(owner, id);
    expect(v0.revision).toBe(0);
    expect(v0.profile.experience).toEqual([]);
    expect(v0.sourceId).toBeNull();
    const v1 = await svc.profile.updateHeader(owner, id, 0, {
      headline: 'Platform engineer',
      location: 'Testville',
      about: 'Synthetic summary.',
    });
    expect(v1.revision).toBe(1);
    expect(v1).toMatchObject({ headline: 'Platform engineer' });
    expect(v1.profile.header).toMatchObject({ location: 'Testville', about: 'Synthetic summary.' });
    expect((await svc.candidates.get(owner, id)).headline).toBe('Platform engineer');
  });

  it('mirrors entries into a manual_entry source with one span per entry and confirmed attested claims', async () => {
    const id = await newCandidate();
    let v = await svc.profile.addEntry(owner, id, 'experience', 0, EXP);
    const exp = v.profile.experience[0]!;
    v = await svc.profile.addEntry(owner, id, 'skills', v.revision, {
      name: 'LangChain',
      level: 'advanced',
      usedIn: [exp.id],
    });
    v = await svc.profile.addEntry(owner, id, 'education', v.revision, {
      institution: 'Test University',
      degree: 'BSc Computing',
      end: '2018',
    });
    v = await svc.profile.addEntry(owner, id, 'certifications', v.revision, {
      name: 'Example Cloud Practitioner',
      issuer: 'Example Org',
      date: '2022-05',
      url: 'https://example.org/cert/1',
    });
    v = await svc.profile.addEntry(owner, id, 'projects', v.revision, {
      name: 'Sample Tool',
      url: 'https://example.org/tool',
      description: 'A synthetic CLI',
      skills: ['Rust'],
    });
    v = await svc.profile.addEntry(owner, id, 'languages', v.revision, {
      language: 'French',
      proficiency: 'native',
    });
    v = await svc.profile.addEntry(owner, id, 'links', v.revision, {
      kind: 'github',
      label: 'GitHub',
      url: 'https://github.com/example-user',
    });

    const claims = await profileClaims(id);
    expect(claims.length).toBeGreaterThan(8);
    for (const c of claims) {
      expect(c.assertionStatus).toBe('confirmed');
      expect(c.verification).toBe('candidate_attested');
    }
    const predicates = new Set(claims.map((c) => c.predicate));
    for (const p of [
      'held_title',
      'employed_at',
      'responsible_for',
      'used_skill',
      'earned_degree',
      'holds_certification',
      'worked_on_project',
      'speaks_language',
    ])
      expect(predicates.has(p)).toBe(true);
    // Links are contact details, not facts.
    expect(claims.some((c) => /github\.com/.test(c.valueText))).toBe(false);

    const [src] = await svc.db
      .select()
      .from(sources)
      .where(and(eq(sources.candidateId, id), eq(sources.kind, 'manual_entry')));
    expect(src!.title).toBe('Profile (self-declared)');
    expect(v.sourceId).toBe(src!.id);
    const spans = await svc.db.select().from(sourceSpans).where(eq(sourceSpans.candidateId, id));
    expect(spans.map((s) => s.path).sort()).toEqual(
      [
        exp.id,
        v.profile.skills[0]!.id,
        v.profile.education[0]!.id,
        v.profile.certifications[0]!.id,
        v.profile.projects[0]!.id,
        v.profile.languages[0]!.id,
      ].sort(),
    );
    const supports = await svc.db.select().from(claimSupports).where(eq(claimSupports.candidateId, id));
    expect(supports.length).toBe(claims.length);
    // The claim is readable through the normal claim queries and its support has an excerpt from the source thread.
    const listed = await svc.evidence.listClaims(owner, id, { status: 'confirmed', q: 'LangChain' });
    const lc = listed.items.find((c) => c.valueText === 'LangChain')!;
    expect(lc.supports[0]).toMatchObject({
      sourceKind: 'manual_entry',
      sourceTitle: 'Profile (self-declared)',
    });
    expect(lc.supports[0]!.excerpt).toContain('LangChain');
    // One snapshot only: history lives in claim revisions, not in stacked snapshots.
    const snaps = await svc.db.select().from(sourceSnapshots).where(eq(sourceSnapshots.candidateId, id));
    expect(snaps).toHaveLength(1);
  });

  it('a profile skill such as LangChain is a confirmed claim that matching uses', async () => {
    const id = await newCandidate('Matching Candidate');
    const v = await svc.profile.addEntry(owner, id, 'skills', 0, { name: 'LangChain' });
    const [claim] = (await profileClaims(id)).filter((c) => c.valueText === 'LangChain');
    expect(claim).toMatchObject({ assertionStatus: 'confirmed', verification: 'candidate_attested' });
    expect(v.recognisedSkills[v.profile.skills[0]!.id]).toBe('LangChain');

    const app = await svc.jobs.createApplication(owner, {
      candidateId: id,
      text: 'Applied AI Engineer\nCompany: Example Labs\nLocation: Remote\n\nRequirements\n- Experience with LangChain\n- Kubernetes in production\n',
    });
    await svc.jobs.matchApplication(owner, app.id);
    const matches = await svc.jobs.getMatches(owner, app.id);
    const lc = matches.items.find((i) => i.requirement.canonical === 'LangChain')!.match!;
    expect(lc.grade).toBe('direct');
    expect(lc.evidence.map((e) => e.claimId)).toContain(claim!.id);
    expect(matches.items.find((i) => i.requirement.canonical === 'Kubernetes')!.match!.grade).not.toBe(
      'direct',
    );
  });

  it('editing updates the same claim, replacing a bullet retires the old one, deleting retires everything of the entry', async () => {
    const id = await newCandidate();
    let v = await svc.profile.addEntry(owner, id, 'experience', 0, EXP);
    const exp = v.profile.experience[0]!;
    const before = await profileClaims(id);
    const title = before.find((c) => c.predicate === 'held_title')!;

    v = await svc.profile.updateEntry(owner, id, 'experience', exp.id, v.revision, {
      bullets: ['Built the internal deployment tool', 'Led the migration to a new CI system'],
    });
    const mid = await profileClaims(id);
    const kept = before.find((c) => c.valueText === 'Built the internal deployment tool')!;
    expect(mid.find((c) => c.id === kept.id)!.revision).toBe(kept.revision); // untouched claims are not rewritten
    expect(mid.find((c) => c.id === title.id)!.revision).toBe(title.revision);
    v = await svc.profile.updateEntry(owner, id, 'experience', exp.id, v.revision, {
      title: 'Senior Platform Engineer',
    });
    const after = await profileClaims(id);
    const title2 = after.find((c) => c.predicate === 'held_title')!;
    expect(title2.id).toBe(title.id); // same claim, new statement
    expect(title2.valueText).toBe('Senior Platform Engineer, Fictional Systems Ltd');
    expect(title2.revision).toBe(title.revision + 1);
    const bullets = after.filter((c) => c.predicate === 'responsible_for');
    const byText = Object.fromEntries(bullets.map((b) => [b.valueText, b.assertionStatus]));
    expect(byText).toEqual({
      'Built the internal deployment tool': 'confirmed',
      'Mentored two junior engineers': 'superseded',
      'Led the migration to a new CI system': 'confirmed',
    });

    v = await svc.profile.deleteEntry(owner, id, 'experience', exp.id, v.revision);
    expect((await profileClaims(id)).every((c) => c.assertionStatus === 'superseded')).toBe(true);
    expect(v.profile.experience).toEqual([]);
    // Retired claims are never offered as evidence.
    const confirmed = await svc.evidence.listClaims(owner, id, { status: 'confirmed' });
    expect(confirmed.items).toEqual([]);
    // Adding the same bullet again revives its claim instead of duplicating it.
    v = await svc.profile.addEntry(owner, id, 'experience', v.revision, {
      ...EXP,
      id: exp.id,
      bullets: [EXP.bullets[0]!],
    });
    const revived = (await profileClaims(id)).filter((c) => c.valueText === EXP.bullets[0]);
    expect(revived).toHaveLength(1);
    expect(revived[0]!.assertionStatus).toBe('confirmed');
  });

  it('never touches claims from other sources and respects a claim the user rejected', async () => {
    const id = await newCandidate();
    const other = await svc.evidence.createClaim(owner, id, {
      predicate: 'used_skill',
      entityLabel: 'Go',
      valueText: 'Go',
    });
    const imported = await svc.evidence.importText(owner, id, {
      title: 'Notes',
      text: 'Experience\nStaff Engineer, Example Corp  Jan 2015 - Mar 2018\n- Built things',
    });
    let v = await svc.profile.addEntry(owner, id, 'skills', 0, { name: 'Rust' });
    const rust = (await profileClaims(id)).find((c) => c.valueText === 'Rust')!;
    await svc.evidence.reject(owner, rust.id);
    v = await svc.profile.updateEntry(owner, id, 'skills', v.profile.skills[0]!.id, v.revision, {
      level: 'beginner',
    });
    // The statement changed (level), so the user's own edit re-asserts it.
    expect((await profileClaims(id)).find((c) => c.id === rust.id)!.assertionStatus).toBe('confirmed');
    await svc.evidence.reject(owner, rust.id);
    v = await svc.profile.addEntry(owner, id, 'skills', v.revision, { name: 'Zig' });
    expect((await profileClaims(id)).find((c) => c.id === rust.id)!.assertionStatus).toBe('rejected'); // unchanged statement: still rejected
    v = await svc.profile.deleteEntry(owner, id, 'skills', v.profile.skills[0]!.id, v.revision);

    const all = await svc.db.select().from(evidenceClaims).where(eq(evidenceClaims.candidateId, id));
    const foreign = all.filter((c) => (c.value as { origin?: string }).origin !== 'profile');
    expect(foreign.find((c) => c.id === other.id)).toMatchObject({
      assertionStatus: 'confirmed',
      revision: other.revision,
    });
    expect(foreign.length).toBe(1 + imported.counts.claims);
    expect(foreign.filter((c) => c.assertionStatus === 'proposed')).toHaveLength(imported.counts.claims);
  });

  it('uses optimistic concurrency', async () => {
    const id = await newCandidate();
    const v1 = await svc.profile.addEntry(owner, id, 'languages', 0, { language: 'German' });
    expect(await codeOf(svc.profile.addEntry(owner, id, 'languages', 0, { language: 'Italian' }))).toBe(
      'stale_revision',
    );
    expect(await codeOf(svc.profile.addEntry(owner, id, 'languages', 5, { language: 'Italian' }))).toBe(
      'stale_revision',
    );
    const v2 = await svc.profile.addEntry(owner, id, 'languages', v1.revision, { language: 'Italian' });
    expect(v2.revision).toBe(v1.revision + 1);
    // A rejected edit changes nothing, including claims.
    expect(
      await codeOf(
        svc.profile.apply(owner, id, {
          revision: v2.revision,
          ops: [
            { op: 'upsert', section: 'languages', entry: { language: 'Spanish' } },
            { op: 'delete', section: 'languages', id: '6f1f3a4e-0000-4000-8000-000000000000' },
          ],
        }),
      ),
    ).toBe('not_found');
    expect((await svc.profile.get(owner, id)).profile.languages).toHaveLength(2);
    expect((await profileClaims(id)).filter((c) => c.valueText.startsWith('Spanish'))).toHaveLength(0);
  });

  it('enforces roles and candidate isolation', async () => {
    const a = await newCandidate('Candidate A');
    const b = await newCandidate('Candidate B');
    const viewer: Actor = { ...owner, role: 'viewer' };
    expect(await codeOf(svc.profile.addEntry(viewer, a, 'languages', 0, { language: 'French' }))).toBe(
      'forbidden',
    );
    expect((await svc.profile.get(viewer, a)).revision).toBe(0); // viewers can read
    const scoped: Actor = {
      ...owner,
      kind: 'mcp_token',
      role: 'viewer',
      candidateScope: [a],
      scopes: ['profile:write'],
    };
    expect(await codeOf(svc.profile.get(scoped, b))).toBe('not_found');
    expect(await codeOf(svc.profile.addEntry(scoped, b, 'languages', 0, { language: 'French' }))).toBe(
      'not_found',
    );
    const noScope: Actor = { ...scoped, scopes: ['candidates:read'] };
    expect(await codeOf(svc.profile.addEntry(noScope, a, 'languages', 0, { language: 'French' }))).toBe(
      'forbidden',
    );
    await svc.profile.addEntry(scoped, a, 'languages', 0, { language: 'French' });
    expect((await svc.profile.get(owner, b)).profile.languages).toEqual([]);
    expect(await profileClaims(b)).toEqual([]);
    // Deleting an experience also removes it from "where used".
    let v = await svc.profile.addEntry(owner, a, 'experience', 1, EXP);
    v = await svc.profile.addEntry(owner, a, 'skills', v.revision, {
      name: 'Go',
      usedIn: [v.profile.experience[0]!.id],
    });
    v = await svc.profile.deleteEntry(owner, a, 'experience', v.profile.experience[0]!.id, v.revision);
    expect(v.profile.skills[0]!.usedIn).toEqual([]);
  });

  it('is part of the candidate export and is removed with the candidate', async () => {
    const id = await newCandidate('Deletable Candidate');
    await svc.profile.addEntry(owner, id, 'languages', 0, { language: 'French' });
    const exported = await svc.privacy.exportBundle(owner, id);
    expect((exported.bundle.tables as Record<string, unknown[]>).candidate_self_profiles).toHaveLength(1);
    const req = await svc.privacy.requestDeletion(owner, id);
    expect(req.willDelete.rows.candidate_self_profiles).toBe(1);
    await svc.privacy.deleteCandidate(owner, id, {
      confirmationToken: req.confirmationToken,
      confirmName: 'Deletable Candidate',
    });
    expect(
      await svc.db.select().from(candidateSelfProfiles).where(eq(candidateSelfProfiles.candidateId, id)),
    ).toEqual([]);
  });

  it('records MCP token label and actor kind in the audit log', async () => {
    const id = await newCandidate();
    const token: Actor = {
      ...owner,
      kind: 'mcp_token',
      id: 'tok',
      role: 'viewer',
      candidateScope: null,
      scopes: ['profile:write'],
      label: 'Codex',
    };
    await svc.profile.addEntry(token, id, 'languages', 0, { language: 'French' });
    const { auditEvents } = await import('@resume-studio/db');
    const rows = await svc.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'profile.update'), eq(auditEvents.targetId, id)));
    expect(rows[0]).toMatchObject({ actorType: 'mcp_token' });
    expect(rows[0]!.meta).toMatchObject({ via: 'MCP token Codex' });
  });
});
