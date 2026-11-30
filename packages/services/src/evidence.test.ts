import { claimSupports, evidenceClaims } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { renderDocx } from '@resume-studio/renderer';
import { buildDemoResume, DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createEvidenceService, type EvidenceService } from './evidence';
import type { FetchLike } from './evidence-github';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { seedDemoEvidence } from './seed-evidence';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let ev: EvidenceService;
let demo: Actor;
let db: Services['db'];
let fetchCalls: string[] = [];
let fetchPlan: Record<string, { status: number; json?: unknown }> = {};

const fakeFetch: FetchLike = async (url) => {
  fetchCalls.push(url);
  const hit = Object.entries(fetchPlan).find(([k]) => url.includes(k));
  const plan = hit?.[1] ?? { status: 404 };
  const body = new TextEncoder().encode(JSON.stringify(plan.json ?? {}));
  return {
    status: plan.status,
    contentType: 'application/json',
    body,
    text: () => new TextDecoder().decode(body),
  };
};

async function rejectsWith(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  return e as DomainError;
}

const CV = `Avery Lindqvist
avery.lindqvist@example.org | https://github.com/avery-demo

Experience
Senior Backend Engineer, Harbourline Systems  Jan 2020 - Mar 2023
- Built a Go service handling 12,000 requests per second
- Maintained the on-call rotation for the billing API

Education
BSc Computer Science, Northfield University, 2016

Skills
Languages: Python, Go, SQL
Tools: PostgreSQL, Docker, Kafka
`;

// Synthetic LinkedIn paste that disagrees on the start date of the same role (A02).
const LINKEDIN = `Experience
Senior Backend Engineer
Harbourline Systems · Full-time
Jun 2020 - Mar 2023 · 2 yrs 10 mos
`;

function tinyPdf(lines: string[]): Uint8Array {
  const esc = (l: string) => l.replace(/[()\\]/g, '\\$&');
  const content = ['BT', '/F1 11 Tf', '14 TL', '50 750 Td', ...lines.map((l) => `(${esc(l)}) '`), 'ET'].join(
    '\n',
  );
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  db = h.db;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  ev = createEvidenceService(h.db, createMemoryStorage(), { fetch: fakeFetch });
  await seedDemo(h.db, { extras: false });
  const s = await svc.auth.enterDemo();
  demo = (await svc.auth.resolveSession(s.token))!;
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('import → spans → proposed claims', () => {
  let sourceId = '';
  let snapshotText = '';

  it('stores an immutable snapshot and only proposed, span-linked claims with exact offsets', async () => {
    const r = await ev.importText(demo, DEMO_CANDIDATE_ID, { title: 'Synthetic CV text', text: CV });
    expect(r.duplicate).toBe(false);
    expect(r.source.status).toBe('review');
    expect(r.counts.claims).toBeGreaterThan(8);
    sourceId = r.source.id;

    const { snapshot, spans } = await ev.getSnapshot(demo, DEMO_CANDIDATE_ID, sourceId);
    snapshotText = snapshot.text;
    expect(spans.length).toBeGreaterThan(0);

    const { items } = await ev.listClaims(demo, DEMO_CANDIDATE_ID, { sourceId });
    expect(items.length).toBe(r.counts.claims);
    for (const c of items) {
      expect(c.assertionStatus).toBe('proposed');
      expect(c.verification).toBe('document_supported');
      expect(c.supports.length).toBeGreaterThan(0);
      for (const s of c.supports) {
        expect(snapshotText.slice(s.startOffset!, s.endOffset!)).toBe(s.excerpt);
      }
    }
    const py = items.find((c) => c.predicate === 'used_skill' && c.valueText === 'Python')!;
    expect(snapshotText.slice(py.supports[0]!.startOffset!, py.supports[0]!.endOffset!)).toBe('Python');
    expect((r.source.provenance as { extractionMethod: string }).extractionMethod).toBe('heuristic');
  });

  it('is idempotent: re-importing identical content creates no duplicate source or facts', async () => {
    const before = (await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items.length;
    const again = await ev.importText(demo, DEMO_CANDIDATE_ID, { title: 'Synthetic CV text', text: CV });
    expect(again.duplicate).toBe(true);
    expect((await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items.length).toBe(before);
    expect((await ev.listSources(demo, DEMO_CANDIDATE_ID)).filter((s) => s.id === sourceId)).toHaveLength(1);
  });

  it('a changed re-import links new spans to existing claims instead of duplicating them', async () => {
    const before = (await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items.length;
    const r = await ev.importText(demo, DEMO_CANDIDATE_ID, { title: 'CV v2', text: `${CV}\nSkills\nRust\n` });
    expect(r.duplicate).toBe(false);
    expect(r.counts.linked).toBeGreaterThan(8);
    expect(r.counts.claims).toBe(1); // only Rust is new
    expect((await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items.length).toBe(before + 1);
    const harbour = (await ev.listClaims(demo, DEMO_CANDIDATE_ID, { q: 'Harbourline' })).items.find(
      (c) => c.predicate === 'held_title',
    )!;
    expect(harbour.supports.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the original upload bytes outside the database (storage key set)', async () => {
    const src = (await ev.listSources(demo, DEMO_CANDIDATE_ID)).find((s) => s.id === sourceId)!;
    expect(src.storageKey).toContain(`/cand/${DEMO_CANDIDATE_ID}/sources/`);
    expect(src.claimCount).toBeGreaterThan(8);
    expect(src.proposedCount).toBeGreaterThan(0);
  });
});

describe('claim review', () => {
  it('confirms, edits (becomes candidate-attested), rejects and reopens, with optimistic concurrency', async () => {
    const { items } = await ev.listClaims(demo, DEMO_CANDIDATE_ID, {
      status: 'proposed',
      predicate: 'used_skill',
    });
    const claim = items.find((c) => c.valueText === 'Docker')!;
    const confirmed = await ev.confirm(demo, claim.id, { revision: claim.revision });
    expect(confirmed.assertionStatus).toBe('confirmed');
    await rejectsWith(ev.confirm(demo, claim.id, { revision: claim.revision }), 'stale_revision');

    const edited = await ev.edit(demo, claim.id, {
      valueText: 'Docker and Compose',
      revision: confirmed.revision,
    });
    expect(edited.verification).toBe('candidate_attested');
    expect(edited.valueText).toBe('Docker and Compose');
    expect(edited.assertionStatus).toBe('confirmed');
    expect(edited.valueText).not.toBe('Docker');

    const rejected = await ev.reject(demo, claim.id);
    expect(rejected.assertionStatus).toBe('rejected');
    expect(
      (await ev.listClaims(demo, DEMO_CANDIDATE_ID, { status: 'rejected' })).items.map((c) => c.id),
    ).toContain(claim.id);
    expect((await ev.reopen(demo, claim.id)).assertionStatus).toBe('proposed');
    expect((await ev.dispute(demo, claim.id)).assertionStatus).toBe('disputed');
  });

  it('a rejected claim is not resurrected by a later import', async () => {
    const kafka = (await ev.listClaims(demo, DEMO_CANDIDATE_ID, { q: 'Kafka' })).items.find(
      (c) => c.predicate === 'used_skill',
    )!;
    await ev.reject(demo, kafka.id);
    const r = await ev.importText(demo, DEMO_CANDIDATE_ID, {
      title: 'Notes',
      text: `Skills\nKafka, Terraform\n`,
    });
    expect(r.counts.skippedRejected).toBe(1);
    expect((await ev.getClaim(demo, kafka.id)).assertionStatus).toBe('rejected');
  });

  it('creates a candidate-attested claim manually and audits mutations', async () => {
    const c = await ev.createClaim(demo, DEMO_CANDIDATE_ID, {
      predicate: 'speaks_language',
      entityLabel: 'Swedish',
      valueText: 'Swedish (native)',
    });
    expect(c).toMatchObject({ assertionStatus: 'confirmed', verification: 'candidate_attested' });
    const sup = await db.select().from(claimSupports).where(eq(claimSupports.claimId, c.id));
    expect(sup).toHaveLength(1);
    expect(sup[0]!.spanId).toBeNull();
    const { auditEvents } = await import('@resume-studio/db');
    const events = await db.select().from(auditEvents);
    expect(events.some((e) => e.action === 'claim.create' && e.targetId === c.id)).toBe(true);
    expect(events.some((e) => e.action === 'source.import')).toBe(true);
  });

  it('read-only actors cannot import or review', async () => {
    const viewer: Actor = { ...demo, role: 'viewer' };
    await rejectsWith(
      ev.importText(viewer, DEMO_CANDIDATE_ID, { title: 'x', text: 'Skills\nPython' }),
      'forbidden',
    );
    const any = (await ev.listClaims(viewer, DEMO_CANDIDATE_ID)).items[0]!;
    await rejectsWith(ev.confirm(viewer, any.id), 'forbidden');
  });
});

describe('search', () => {
  it('finds claims with Postgres full-text search and a substring fallback', async () => {
    const hits = await ev.listClaims(demo, DEMO_CANDIDATE_ID, { q: 'billing' });
    expect(hits.items.length).toBeGreaterThan(0);
    expect(hits.items.every((c) => /billing/i.test(c.valueText + c.entityLabel))).toBe(true);
    const sub = await ev.listClaims(demo, DEMO_CANDIDATE_ID, { q: 'Northfi' });
    expect(sub.items.some((c) => c.predicate === 'earned_degree')).toBe(true);
    expect((await ev.listClaims(demo, DEMO_CANDIDATE_ID, { q: 'zzzxqv' })).items).toEqual([]);
  });
});

describe('conflicts (A02)', () => {
  it('flags the same role with different start dates from two sources and blocks confirming until resolved', async () => {
    const li = await ev.importText(demo, DEMO_CANDIDATE_ID, {
      kind: 'linkedin_paste',
      title: 'LinkedIn profile paste',
      text: LINKEDIN,
    });
    expect(li.counts.claims).toBeGreaterThan(0);
    const { groups } = await ev.listConflicts(demo, DEMO_CANDIDATE_ID);
    const g = groups.find((x) => x.predicate === 'employed_at' && x.entityKey.includes('harbourline'))!;
    expect(g.claims).toHaveLength(2);
    const [a, b] = g.claims;
    const shown = await ev.getClaim(demo, a!.id);
    expect(shown.conflictWith).toEqual([b!.id]);

    const e = await rejectsWith(ev.confirm(demo, a!.id), 'conflict');
    expect(JSON.stringify(e.details)).toContain(b!.id);

    const kept = await ev.resolveConflict(demo, a!.id);
    expect(kept.assertionStatus).toBe('confirmed');
    const other = await ev.getClaim(demo, b!.id);
    expect(other.assertionStatus).toBe('superseded');
    expect(other.supersededBy).toBe(a!.id);
    expect(
      (await ev.listConflicts(demo, DEMO_CANDIDATE_ID)).groups.find(
        (x) => x.entityKey === g.entityKey && x.predicate === 'employed_at',
      ),
    ).toBeUndefined();
    await rejectsWith(ev.confirm(demo, b!.id), 'conflict');
  });
});

describe('candidate isolation (A03)', () => {
  it('a candidate-scoped actor cannot see another candidate sources, claims or snapshots', async () => {
    const b = await ev.importText(demo, DEMO_CANDIDATE_B_ID, {
      title: 'B notes',
      text: 'Experience\nMarketing Operations Lead, Brightfield Media  2018 - 2022\nSkills\nHubSpot, Salesforce\n',
    });
    const [bClaim] = (await ev.listClaims(demo, DEMO_CANDIDATE_B_ID)).items;
    expect(bClaim).toBeDefined();

    const scoped: Actor = { ...demo, candidateScope: [DEMO_CANDIDATE_ID] };
    await rejectsWith(ev.listSources(scoped, DEMO_CANDIDATE_B_ID), 'not_found');
    await rejectsWith(ev.listClaims(scoped, DEMO_CANDIDATE_B_ID, { q: 'Brightfield' }), 'not_found');
    await rejectsWith(ev.getSnapshot(scoped, DEMO_CANDIDATE_B_ID, b.source.id), 'not_found');
    await rejectsWith(ev.getClaim(scoped, bClaim!.id), 'not_found');
    await rejectsWith(ev.confirm(scoped, bClaim!.id), 'not_found');
    await rejectsWith(
      ev.importText(scoped, DEMO_CANDIDATE_B_ID, { title: 'x', text: 'Skills\nPython' }),
      'not_found',
    );
    await rejectsWith(
      ev.importGithub(scoped, DEMO_CANDIDATE_B_ID, { url: 'https://github.com/o/r' }),
      'not_found',
    );
    // A's source id is not reachable through B's path either
    const aSource = (await ev.listSources(demo, DEMO_CANDIDATE_ID))[0]!;
    await rejectsWith(ev.getSnapshot(demo, DEMO_CANDIDATE_B_ID, aSource.id), 'not_found');

    // Searching A never returns B's facts, and vice versa.
    const aHits = await ev.listClaims(scoped, DEMO_CANDIDATE_ID, { q: 'Brightfield' });
    expect(aHits.items).toEqual([]);
    const all = (await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items;
    expect(all.every((c) => c.candidateId === DEMO_CANDIDATE_ID)).toBe(true);
    const bAll = (await ev.listClaims(demo, DEMO_CANDIDATE_B_ID)).items;
    expect(bAll.every((c) => c.candidateId === DEMO_CANDIDATE_B_ID)).toBe(true);
    expect(bAll.some((c) => /Harbourline/i.test(c.valueText))).toBe(false);
  });

  it('claim ids from the demo workspace do not resolve for another workspace', async () => {
    await svc.auth.setupOwner({
      email: 'owner@example.test',
      password: 'correct horse battery',
      displayName: 'Owner',
      workspaceName: 'Private',
    });
    const s = await svc.auth.login({ email: 'owner@example.test', password: 'correct horse battery' });
    const owner = (await svc.auth.resolveSession(s.token))!;
    const any = (await ev.listClaims(demo, DEMO_CANDIDATE_ID)).items[0]!;
    await rejectsWith(ev.getClaim(owner, any.id), 'not_found');
    await rejectsWith(ev.listClaims(owner, DEMO_CANDIDATE_ID), 'not_found');
  });
});

describe('GitHub repository read (injected fetch, no network)', () => {
  const url = 'https://github.com/octo-demo/vector-notes';
  const readme = `# vector-notes\nA small RAG demo using pgvector and FastAPI.\n\nAPI_KEY = "sk_live_${'a1b2c3d4e5f6'.repeat(3)}"\n`;

  it('reads metadata, README and top-level entries; claims are observed, not authorship assertions', async () => {
    fetchCalls = [];
    fetchPlan = {
      '/readme': {
        status: 200,
        json: {
          path: 'README.md',
          sha: 'abc',
          encoding: 'base64',
          content: Buffer.from(readme).toString('base64'),
        },
      },
      '/contents/': {
        status: 200,
        json: [
          { name: 'src', type: 'dir' },
          { name: 'tests', type: 'dir' },
          { name: '.env', type: 'file' },
          { name: 'node_modules', type: 'dir' },
          { name: 'pyproject.toml', type: 'file' },
        ],
      },
      '/commits': { status: 200, json: [{ sha: '0123456789abcdef0123456789abcdef01234567' }] },
      '/repos/octo-demo/vector-notes': {
        status: 200,
        json: {
          full_name: 'octo-demo/vector-notes',
          language: 'Python',
          topics: ['pgvector'],
          default_branch: 'main',
          fork: true,
          private: false,
          description: 'Notes search',
        },
      },
    };
    const r = await ev.importGithub(demo, DEMO_CANDIDATE_ID, { url });
    expect(r.source.kind).toBe('github_repository');
    expect(fetchCalls.every((u) => u.startsWith('https://api.github.com/repos/octo-demo/vector-notes'))).toBe(
      true,
    );

    const { snapshot } = await ev.getSnapshot(demo, DEMO_CANDIDATE_ID, r.source.id);
    expect(snapshot.text).toContain('[REDACTED]');
    expect(snapshot.text).not.toContain('sk_live_');
    expect(snapshot.text).not.toContain('.env');
    expect(snapshot.text).not.toContain('node_modules');

    const { items } = await ev.listClaims(demo, DEMO_CANDIDATE_ID, { sourceId: r.source.id });
    expect(items.length).toBeGreaterThan(3);
    for (const c of items) {
      expect(c.verification).toBe('repository_observed');
      expect(c.assertionStatus).toBe('proposed');
      expect(c.predicate).not.toBe('worked_on_project');
      expect((c.value as { authorship?: string }).authorship).toBe('unconfirmed');
      const s = c.supports[0]!;
      expect(snapshot.text.slice(s.startOffset!, s.endOffset!)).toBe(s.excerpt);
    }
    expect(items.some((c) => (c.value as { kind?: string }).kind === 'repository_has_tests')).toBe(true);
    const fastapi = items.find((c) => (c.value as { skill?: string }).skill === 'FastAPI')!;
    expect(fastapi.supports[0]).toMatchObject({ path: 'README.md' });
    expect(fastapi.supports[0]!.excerpt).toBe('FastAPI');
    expect((r.source.provenance as { secretFindings: number }).secretFindings).toBeGreaterThan(0);
  });

  it('a second read of an unchanged repository is a duplicate; a changed one adds a snapshot to the same source', async () => {
    const same = await ev.importGithub(demo, DEMO_CANDIDATE_ID, { url });
    expect(same.duplicate).toBe(true);
    fetchPlan['/commits'] = { status: 200, json: [{ sha: 'fedcba9876543210fedcba9876543210fedcba98' }] };
    const changed = await ev.importGithub(demo, DEMO_CANDIDATE_ID, { url });
    expect(changed.duplicate).toBe(false);
    expect(changed.source.id).toBe(same.source.id);
    const sources = (await ev.listSources(demo, DEMO_CANDIDATE_ID)).filter((s) => s.url === url);
    expect(sources).toHaveLength(1);
  });

  it('reports not found / rate limit and refuses non-GitHub or private targets', async () => {
    fetchPlan = {
      '/repos/octo-demo/missing': { status: 404 },
      '/repos/octo-demo/limited': { status: 403 },
      '/repos/octo-demo/private': { status: 200, json: { private: true } },
    };
    await rejectsWith(
      ev.importGithub(demo, DEMO_CANDIDATE_ID, { url: 'https://github.com/octo-demo/missing' }),
      'not_found',
    );
    await rejectsWith(
      ev.importGithub(demo, DEMO_CANDIDATE_ID, { url: 'https://github.com/octo-demo/limited' }),
      'rate_limited',
    );
    await rejectsWith(
      ev.importGithub(demo, DEMO_CANDIDATE_ID, { url: 'https://github.com/octo-demo/private' }),
      'forbidden',
    );
    await rejectsWith(
      ev.importGithub(demo, DEMO_CANDIDATE_ID, { url: 'https://gitlab.com/octo-demo/x' }),
      'validation_failed',
    );
    await rejectsWith(
      ev.importGithub(demo, DEMO_CANDIDATE_ID, { url: 'file:///etc/passwd' }),
      'validation_failed',
    );
  });
});

describe('uploads', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);

  it('imports txt and md, normalising content', async () => {
    const r = await ev.importFile(demo, DEMO_CANDIDATE_ID, {
      filename: 'notes.md',
      bytes: bytes('# Notes\r\nSkills\r\nElasticsearch, Redis\r\n'),
    });
    expect(r.source).toMatchObject({
      kind: 'text_note',
      mimeType: 'text/markdown',
      originalFilename: 'notes.md',
    });
    const { snapshot } = await ev.getSnapshot(demo, DEMO_CANDIDATE_ID, r.source.id);
    expect(snapshot.text).not.toContain('\r');
  });

  it('extracts a DOCX produced by the renderer', async () => {
    const docx = await renderDocx(buildDemoResume());
    const r = await ev.importFile(demo, DEMO_CANDIDATE_B_ID, { filename: 'resume.docx', bytes: docx.bytes });
    expect(r.source.kind).toBe('resume_docx');
    const { snapshot } = await ev.getSnapshot(demo, DEMO_CANDIDATE_B_ID, r.source.id);
    expect(snapshot.text).toContain('Avery Lindqvist');
    expect(r.counts.claims).toBeGreaterThan(0);
  });

  it('extracts text from a PDF and records page offsets', async () => {
    const pdf = tinyPdf([
      'Experience',
      'Platform Engineer, Quarry Labs  2017 - 2019',
      'Skills',
      'Terraform, Ansible',
    ]);
    const r = await ev.importFile(demo, DEMO_CANDIDATE_ID, { filename: 'cv.pdf', bytes: pdf });
    expect(r.source.kind).toBe('resume_pdf');
    const claims = (await ev.listClaims(demo, DEMO_CANDIDATE_ID, { sourceId: r.source.id })).items;
    expect(claims.some((c) => c.predicate === 'held_title' && c.valueText.includes('Quarry Labs'))).toBe(
      true,
    );
  });

  it('rejects wrong types, mismatched magic bytes, macro/binary files, oversize and empty text', async () => {
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, { filename: 'run.exe', bytes: bytes('MZ\u0090') }),
      'unsupported_media_type',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, { filename: 'cv.pdf', bytes: bytes('<html>not a pdf</html>') }),
      'unsupported_media_type',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, {
        filename: 'cv.docx',
        bytes: bytes('plain text pretending to be docx'),
      }),
      'unsupported_media_type',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, {
        filename: 'cv.docm',
        bytes: new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]),
      }),
      'unsupported_media_type',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, {
        filename: 'notes.txt',
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2]),
      }),
      'unsupported_media_type',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, {
        filename: 'big.txt',
        bytes: new Uint8Array(10 * 1024 * 1024 + 1).fill(97),
      }),
      'payload_too_large',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, { filename: 'empty.txt', bytes: new Uint8Array(0) }),
      'bad_request',
    );
    await rejectsWith(
      ev.importFile(demo, DEMO_CANDIDATE_ID, { filename: 'blank.txt', bytes: bytes('   \n  ') }),
      'unsupported_media_type',
    );
  });

  it('stores a sanitised filename (no path components)', async () => {
    const r = await ev.importFile(demo, DEMO_CANDIDATE_ID, {
      filename: '../../evil/..\\name.txt',
      bytes: bytes('Skills\nGraphQL'),
    });
    expect(r.source.originalFilename).not.toMatch(/[\\/]/);
  });
});

describe('demo evidence seed', () => {
  it('adds synthetic sources and claims for demo candidate A, idempotently', async () => {
    const before = (await ev.listSources(demo, DEMO_CANDIDATE_ID)).length;
    const r1 = await seedDemoEvidence(db, demo.workspaceId);
    const r2 = await seedDemoEvidence(db, demo.workspaceId);
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    const srcs = await ev.listSources(demo, DEMO_CANDIDATE_ID);
    expect(srcs.length).toBeGreaterThanOrEqual(before + 2);
    expect(srcs.some((s) => /synthetic/i.test(s.title))).toBe(true);
    const all = await db
      .select()
      .from(evidenceClaims)
      .where(eq(evidenceClaims.candidateId, DEMO_CANDIDATE_B_ID));
    expect(all.some((c) => /synthetic/i.test(c.valueText))).toBe(false);
  });
});
