import { createTestDb } from '@resume-studio/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { loadTwinIndex } from './evidence-merge';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

// Synthetic data only: fictional person and employers.
let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let cand: string;

const CV = `Robin Testwell
robin@example.org

Experience
Senior Backend Engineer, Harbourline Systems  Jan 2020 - Mar 2023
- Built a Go service handling 12,000 requests per second
- Maintained the on-call rotation for the billing API

Skills
Languages: Python, Go, SQL
`;

const JOB = `Backend Engineer
Company: Lumenvale Analytics
Location: Remote

Requirements
- Strong Python skills
- Experience building Go services
`;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  cand = (await svc.candidates.create(owner, { displayName: 'Robin Testwell' })).id;
  await svc.profile.addEntry(owner, cand, 'experience', 0, {
    company: 'Harbourline Systems Ltd',
    title: 'Senior Backend Engineer',
    start: '2020-01',
    end: '2023-03',
    current: false,
    bullets: [
      'Maintained the on-call rotation for the billing API',
      'Built a Go service handling 12,000 requests per second',
    ],
    skills: ['Python'],
  });
  await svc.evidence.importText(owner, cand, { title: 'Robin CV', text: CV });
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('the same role from the Profile and an imported resume', () => {
  it('is shown once in the vault, with both sources, and nothing is deleted', async () => {
    const raw = (await svc.evidence.listClaims(owner, cand, { merged: false, limit: 500 })).items;
    const merged = (await svc.evidence.listClaims(owner, cand, { limit: 500 })).items;
    expect(merged.length).toBeLessThan(raw.length);
    const counts = await svc.evidence.statusCounts(owner, cand);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(
      merged.filter((c) => c.assertionStatus !== 'superseded').length,
    );

    const titles = (items: typeof raw) =>
      items.filter((c) => c.predicate === 'held_title' && /backend engineer/i.test(c.valueText));
    expect(titles(raw)).toHaveLength(2);
    const [title] = titles(merged);
    expect(titles(merged)).toHaveLength(1);
    expect(title!.assertionStatus).toBe('confirmed'); // the Profile claim represents the pair
    expect(title!.twinIds).toHaveLength(1);
    const kinds = new Set(title!.supports.map((s) => s.sourceKind));
    expect(kinds).toEqual(new Set(['manual_entry', 'text_note']));

    // The same bullet appears once; a bullet only the import has stays visible.
    const bullets = merged.filter((c) => /on-call rotation/i.test(c.valueText));
    expect(bullets).toHaveLength(1);
    expect(merged.filter((c) => /12,000 requests/.test(c.valueText))).toHaveLength(1);
    expect(merged.some((c) => /Python/.test(c.valueText) && c.predicate === 'used_skill')).toBe(true);
    // The import's own claims still exist, untouched and still proposed.
    const importedTitle = raw.find((c) => c.id === title!.twinIds[0])!;
    expect(importedTitle.assertionStatus).toBe('proposed');
  });

  it('shows one entry for a search that matches both twins', async () => {
    const hit = (await svc.evidence.listClaims(owner, cand, { q: '12,000' })).items;
    expect(hit.filter((c) => /12,000/.test(c.valueText))).toHaveLength(1);
  });

  it('grades matches against one merged entry (twins never both reach matching)', async () => {
    // Confirm the import's duplicate bullet too: before merging, both confirmed twins were cited side by side.
    const raw = (await svc.evidence.listClaims(owner, cand, { merged: false, limit: 500 })).items;
    for (const c of raw.filter(
      (x) => /12,000 requests/i.test(x.valueText) && x.assertionStatus === 'proposed',
    ))
      await svc.evidence.confirm(owner, c.id);
    const app = await svc.jobs.createApplication(owner, { candidateId: cand, text: JOB });
    await svc.jobs.matchApplication(owner, app.id);
    const ctx = await svc.jobs.candidateContext(owner, app.id);
    const twins = await loadTwinIndex(svc.db, cand, owner.workspaceId);
    expect(twins.primaryOf.size).toBeGreaterThan(0);
    const ids = new Set(ctx.claims.map((c) => c.id));
    for (const [twin, primary] of twins.primaryOf) {
      expect(ids.has(twin) && ids.has(primary)).toBe(false);
    }
    const view = await svc.jobs.getMatches(owner, app.id);
    const goReq = view.items.find((i) => /go services/i.test(i.requirement.phrase))!;
    expect(view.items.map((i) => i.requirement.phrase)).toContain('Experience building Go services');
    expect(goReq.match?.grade).toBe('direct');
    const cited = (goReq.match?.evidence ?? []).map((e) => e.claimId);
    expect(cited.length).toBeGreaterThan(0);
    for (const id of cited) expect(twins.primaryOf.has(id)).toBe(false);
    const labels = (goReq.match?.evidence ?? []).filter((e) => /12,000/.test(e.claim?.valueText ?? ''));
    expect(labels).toHaveLength(1);
  });
});
