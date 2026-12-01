/**
 * MCP tools that do everything the UI does except the model features (SPEC A20/A25 extended, ADR-0012). Every tool goes
 * through the same services as the UI routes, so these tests check scope denial (listing and service level), candidate
 * isolation, parity of the approval and export gates with the direct service calls, and the two-step deletion.
 * Synthetic demo data only; real renderer (no model, no network).
 */
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auditEvents } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import {
  type Actor,
  createMemoryStorage,
  createServices,
  MCP_SCOPE_LABELS,
  MCP_SCOPES,
  type McpScope,
  type Services,
  scopeGroup,
} from '@resume-studio/services';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../../services/src/seed';
import { createMcpHttpHandler } from './http';
import { STUDIO_TOOLS } from './studio-tools';

const ENDPOINT = 'http://localhost:3000/api/mcp';
const READ: McpScope[] = ['candidates:read', 'jobs:read', 'documents:read', 'workspace:read'];

type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: (req: Request) => Promise<Response>;

async function connectWith(scopes: McpScope[], candidateIds: string[] | 'all' = [DEMO_CANDIDATE_ID]) {
  const { token } = await svc.mcpTokens.create(owner, {
    label: 'studio agent',
    scopes,
    ...(candidateIds === 'all' ? { allCandidates: true } : { candidateIds }),
  });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  const actor = (await svc.mcpTokens.authenticate(token))!.actor;
  return { client, actor, token };
}
type Conn = Awaited<ReturnType<typeof connectWith>>;

async function call(c: Conn | Client, name: string, args: Record<string, unknown> = {}) {
  const client = 'client' in c ? c.client : c;
  const res = (await client.callTool({ name, arguments: args })) as CallResult;
  const raw = res.content[0]?.text ?? '{}';
  // biome-ignore lint/suspicious/noExplicitAny: test helper returns untyped JSON
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    body = { error: { code: 'protocol', message: raw } };
  }
  if (process.env.DEBUG_MCP && res.isError)
    console.error(name, JSON.stringify(args).slice(0, 200), raw.slice(0, 400));
  return { isError: res.isError === true, body };
}
const toolNames = async (c: Conn) => (await c.client.listTools()).tools.map((t) => t.name);

async function codeOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return e as DomainError;
}

/** Candidate B (synthetic) gets one application of its own so isolation can be tested against real rows. */
async function bApplication() {
  const existing = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_B_ID }))[0];
  if (existing) return existing;
  const row = await svc.jobs.createApplication(owner, {
    candidateId: DEMO_CANDIDATE_B_ID,
    text: `${POSTING}
Private to candidate B.`,
  });
  return (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_B_ID })).find(
    (x) => x.id === row.id,
  )!;
}

const POSTING = `Platform Engineer
Company: Fictional Systems Ltd
Location: Remote

Requirements
- Python
- Docker
- PostgreSQL
Nice to have
- Kubernetes
`;

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  handler = createMcpHttpHandler(svc);
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('scopes: grouping, listing and service-level enforcement', () => {
  it('every scope has a plain label and a group; new privileged scopes are not in the read group', () => {
    for (const s of MCP_SCOPES) expect(MCP_SCOPE_LABELS[s].length).toBeGreaterThan(10);
    expect(scopeGroup('candidates:read')).toBe('read');
    expect(scopeGroup('applications:write')).toBe('changes');
    expect(scopeGroup('approve')).toBe('approval');
    expect(scopeGroup('export:final')).toBe('approval');
    expect(scopeGroup('privacy')).toBe('privacy');
  });

  it('has unique tool names and every tool names a real scope', () => {
    const names = STUDIO_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of STUDIO_TOOLS)
      for (const sc of Array.isArray(t.scope) ? t.scope : [t.scope]) expect(MCP_SCOPES).toContain(sc);
  });

  it('read scopes list only read tools; privileged tools appear only with their own scope', async () => {
    const read = await connectWith(READ);
    const names = await toolNames(read);
    expect(names).toEqual(
      expect.arrayContaining(['get_application', 'list_questions', 'get_budget_and_usage']),
    );
    for (const forbidden of [
      'create_application',
      'resolve_proposal',
      'approve_document',
      'export_document_final',
      'decide_claim',
      'delete_candidate',
      'build_application_packet',
      'enable_skill',
    ])
      expect(names).not.toContain(forbidden);
    // Every listed tool of a read-only token is a read tool.
    const writeNames = STUDIO_TOOLS.filter((t) => !t.readOnly).map((t) => t.name);
    expect(names.filter((n) => writeNames.includes(n))).toEqual([]);
    // Calling a tool the token does not list is refused.
    const denied = await call(read, 'create_application', { candidateId: DEMO_CANDIDATE_ID, text: POSTING });
    expect(denied.isError).toBe(true);
  });

  it('services refuse a token without the scope even if a tool were called by mistake', async () => {
    const { actor } = await connectWith(['candidates:read', 'profile:write', 'proposals:write']);
    const app = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!;
    const doc = await svc.documents.findMaster(owner, DEMO_CANDIDATE_ID);
    expect((await codeOf(svc.jobs.createFromText(actor, { text: POSTING }))).code).toBe('forbidden');
    expect(
      (await codeOf(svc.jobs.setApplicationStatus(actor, app.id, { status: 'ready', revision: 1 }))).code,
    ).toBe('forbidden');
    expect(
      (await codeOf(svc.documents.saveDraft(actor, doc!.id, { content: doc!.draft as never, revision: 1 })))
        .code,
    ).toBe('forbidden');
    expect((await codeOf(svc.documents.approve(actor, doc!.id, doc!.draftRevision))).code).toBe('forbidden');
    expect(
      (await codeOf(svc.documents.resolveProposal(actor, owner.id, { accept: [], baseRevision: 1 }))).code,
    ).toBe('forbidden');
    expect(
      (await codeOf(svc.documents.export(actor, doc!.id, { format: 'md', final: true }))).message,
    ).toMatch(/export:final/);
    expect((await codeOf(svc.privacy.exportBundle(actor, DEMO_CANDIDATE_ID))).code).toBe('forbidden');
    expect((await codeOf(svc.privacy.requestDeletion(actor, DEMO_CANDIDATE_ID))).code).toBe('forbidden');
    expect((await codeOf(svc.radar.create(actor, { candidateId: DEMO_CANDIDATE_ID, name: 'x' }))).code).toBe(
      'forbidden',
    );
    expect((await codeOf(svc.skills.enable(actor, owner.id))).code).toBe('forbidden');
    expect((await codeOf(svc.evidence.decide(actor, owner.id, 'confirm'))).code).toBe('forbidden');
    expect((await codeOf(svc.copilot.tracker.markApplied(actor, app.id, { confirm: true }))).code).toBe(
      'forbidden',
    );
  });
});

describe('jobs and applications', () => {
  let a: Conn;
  let jobId: string;
  let applicationId: string;

  beforeAll(async () => {
    a = await connectWith(['jobs:read', 'candidates:read', 'applications:write', 'approve']);
  });

  it('imports pasted text, applies it to a candidate and reads requirement matches', async () => {
    const imp = await call(a, 'import_job_posting', { text: POSTING });
    expect(imp.isError).toBe(false);
    jobId = imp.body.jobId;
    expect(imp.body.requirements.map((r: { canonical: string }) => r.canonical.toLowerCase())).toEqual(
      expect.arrayContaining(['python', 'docker']),
    );
    const app = await call(a, 'create_application', { candidateId: DEMO_CANDIDATE_ID, jobId });
    expect(app.isError).toBe(false);
    expect(app.body.status).toBe('saved');
    applicationId = app.body.id;

    const before = await call(a, 'get_application', { applicationId });
    expect(before.body.matches.ran).toBe(false);
    const run = await call(a, 'run_requirement_matching', { applicationId });
    expect(run.isError).toBe(false);
    const after = await call(a, 'get_application', { applicationId });
    expect(after.body.matches.ran).toBe(true);
    expect(after.body.matches.items.length).toBeGreaterThan(0);
    expect(after.body.matches.items[0].match.grade).toBeTruthy();
    expect((await call(a, 'get_job', { jobId })).body.untrustedPostingText).toContain('Platform Engineer');
  });

  it('the application and the services agree (same rows as the UI path)', async () => {
    const row = await svc.jobs.getApplication(owner, applicationId);
    expect(row.status).toBe('saved');
    const list = await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID });
    expect(list.map((x) => x.id)).toContain(applicationId);
  });

  it('rejects an unsafe job URL through the SSRF-safe importer without any request', async () => {
    const r = await call(a, 'import_job_posting', { url: 'http://127.0.0.1:9/job' });
    expect(r.isError).toBe(true);
    expect(['validation_failed', 'unavailable']).toContain(r.body.error.code);
    const both = await call(a, 'import_job_posting', { url: 'https://jobs.example.test/x', text: POSTING });
    expect(both.isError).toBe(true);
  });

  it('edits requirements and company notes', async () => {
    const added = await call(a, 'add_requirement', { jobId, phrase: 'Terraform', priority: 'preferred' });
    expect(added.isError).toBe(false);
    const upd = await call(a, 'update_requirement', { requirementId: added.body.id, priority: 'must' });
    expect(upd.body.priority).toBe('must');
    expect((await call(a, 'delete_requirement', { requirementId: added.body.id })).body.ok).toBe(true);
    expect(
      (await call(a, 'add_company_note', { jobId, note: 'Synthetic note about the company.' })).isError,
    ).toBe(false);
  });

  it('status changes record only; "applied" needs the approve scope and an explicit confirm', async () => {
    const ready = await call(a, 'set_application_status', { applicationId, status: 'ready' });
    expect(ready.body.status).toBe('ready');
    const viaStatus = await call(a, 'set_application_status', { applicationId, status: 'applied' });
    expect(viaStatus.isError).toBe(true);
    expect(viaStatus.body.error.code).toBe('policy_blocked');
    const noConfirm = await call(a, 'mark_application_applied', { applicationId, confirm: false });
    expect(noConfirm.isError).toBe(true);
    const done = await call(a, 'mark_application_applied', { applicationId, confirm: true });
    expect(done.body.status).toBe('applied');
    expect(done.body.appliedAt).toBeTruthy();
    // a token without approve cannot even see the tool
    const noApprove = await connectWith(['jobs:read', 'applications:write']);
    expect(await toolNames(noApprove)).not.toContain('mark_application_applied');
    expect(
      (
        await call(noApprove, 'run_requirement_matching', {
          applicationId,
          confirmedAbsentRequirementIds: [jobId],
        })
      ).isError,
    ).toBe(true);
  });

  it('creates the tailored copy of the master without running a model', async () => {
    const r = await call(a, 'create_tailored_resume_copy', { applicationId });
    // the demo candidate has a master resume, so a fork is created
    expect(r.isError).toBe(false);
    const again = await call(a, 'create_tailored_resume_copy', { applicationId });
    expect(again.body.documentId).toBe(r.body.documentId);
    expect(again.body.created).toBe(false);
    const doc = await svc.documents.get(owner, r.body.documentId);
    expect(doc.applicationId).toBe(applicationId);
    expect(doc.baseDocumentId).toBeTruthy();
  });

  it('a token limited to candidate A cannot reach candidate B', async () => {
    const bApp = await bApplication();
    const bJob = await svc.jobs.get(owner, bApp.jobId);
    expect((await call(a, 'get_application', { applicationId: bApp.id })).body.error.code).toBe('not_found');
    expect(
      (await call(a, 'create_application', { candidateId: DEMO_CANDIDATE_B_ID, text: POSTING })).body.error
        .code,
    ).toBe('not_found');
    expect(
      (await call(a, 'set_application_status', { applicationId: bApp.id, status: 'ready' })).body.error.code,
    ).toBe('not_found');
    // jobs linked only to B are invisible, even by id
    expect((await call(a, 'get_job', { jobId: bApp.jobId })).body.error.code).toBe('not_found');
    expect((await call(a, 'add_requirement', { jobId: bApp.jobId, phrase: 'x' })).body.error.code).toBe(
      'not_found',
    );
    expect(bJob.requirements.length).toBeGreaterThanOrEqual(0);
    const req = bJob.requirements[0];
    if (req)
      expect(
        (await call(a, 'update_requirement', { requirementId: req.id, phrase: 'hijack' })).body.error.code,
      ).toBe('not_found');
    expect(
      (await call(a, 'mark_application_applied', { applicationId: bApp.id, confirm: true })).body.error.code,
    ).toBe('not_found');
  });
});

describe('evidence: sources, claims and approvals', () => {
  let rw: Conn;
  let sessionId: string;
  let claimId: string;

  beforeAll(async () => {
    rw = await connectWith(['candidates:read', 'evidence:write']);
  });

  it('imports a resume file as base64 and keeps the extracted claims proposed', async () => {
    const text =
      'Jane Sample\nSenior Engineer at Fictional Systems Ltd 2019-2023\nBuilt a build pipeline in Python.\n';
    const r = await call(rw, 'import_resume_file', {
      candidateId: DEMO_CANDIDATE_ID,
      filename: 'sample-resume.txt',
      contentBase64: Buffer.from(text).toString('base64'),
      origin: 'resume',
    });
    expect(r.isError).toBe(false);
    expect(r.body.claimStatus).toBe('proposed');
    const src = await call(rw, 'list_evidence_sources', { candidateId: DEMO_CANDIDATE_ID });
    expect(src.body.sources.map((s: { id: string }) => s.id)).toContain(r.body.sourceId);
    const read = await call(rw, 'get_evidence_source', {
      candidateId: DEMO_CANDIDATE_ID,
      sourceId: r.body.sourceId,
    });
    expect(read.body.untrustedText).toContain('Fictional Systems');
    const bad = await call(rw, 'import_resume_file', {
      candidateId: DEMO_CANDIDATE_ID,
      filename: 'evil.exe',
      contentBase64: Buffer.from('MZ not a resume').toString('base64'),
    });
    expect(bad.isError).toBe(true);
  });

  it('records a spoken interview with consent and turns a segment into a PROPOSED claim', async () => {
    const noConsent = await call(rw, 'create_spoken_interview', {
      candidateId: DEMO_CANDIDATE_ID,
      language: 'en',
      consent: false,
    });
    expect(noConsent.isError).toBe(true);
    expect(noConsent.body.error.code).toBe('forbidden');
    const created = await call(rw, 'create_spoken_interview', {
      candidateId: DEMO_CANDIDATE_ID,
      language: 'en',
      consent: true,
      title: 'Synthetic interview',
    });
    expect(created.isError).toBe(false);
    sessionId = created.body.id;
    const t = await call(rw, 'submit_interview_transcript', {
      sessionId,
      text: 'I led the migration of the payments service to Postgres.\n\nI mentored three engineers.',
    });
    expect(t.isError).toBe(false);
    const view = await call(rw, 'get_spoken_interview', { sessionId });
    expect(view.body.segments.length).toBe(2);
    const seg = view.body.segments[0];
    expect(seg.untrustedText).toContain('payments');
    // a claim can only point to a saved transcript
    const early = await call(rw, 'create_claim_from_segment', {
      sessionId,
      segmentId: seg.id,
      predicate: 'responsible_for',
      entityLabel: 'Fictional Systems Ltd',
      valueText: 'Led the migration',
    });
    expect(early.body.error.code).toBe('conflict');
    const fixed = await call(rw, 'edit_interview_segment', {
      sessionId,
      segmentId: seg.id,
      text: seg.untrustedText,
    });
    expect(fixed.isError).toBe(false);
    expect((await call(rw, 'save_interview_as_evidence', { sessionId })).isError).toBe(false);
    const claim = await call(rw, 'create_claim_from_segment', {
      sessionId,
      segmentId: seg.id,
      predicate: 'responsible_for',
      entityLabel: 'Fictional Systems Ltd',
      valueText: 'Led the migration of the payments service to Postgres',
    });
    expect(claim.isError).toBe(false);
    const list = await call(rw, 'list_claims', { candidateId: DEMO_CANDIDATE_ID, status: 'proposed' });
    const mine = list.body.claims.find((c: { valueText: string }) => /payments service/.test(c.valueText));
    expect(mine).toBeTruthy();
    claimId = mine.id;
    // purge audio keeps the transcript; a session with no audio is a no-op that still succeeds
    expect((await call(rw, 'purge_interview_audio', { sessionId })).isError).toBe(false);
    expect((await call(rw, 'get_spoken_interview', { sessionId })).body.segments.length).toBe(2);
  });

  it('confirming a claim is an approval: it needs the approve scope and a fresh revision', async () => {
    expect(await toolNames(rw)).not.toContain('decide_claim');
    const edited = await call(rw, 'edit_claim', {
      claimId,
      revision: 1,
      valueText: 'Led the migration of the payments service to PostgreSQL',
    });
    expect(edited.isError).toBe(false);
    expect(edited.body.status).toBe('proposed'); // editing is not approving
    const ap = await connectWith(['candidates:read', 'approve']);
    const stale = await call(ap, 'decide_claim', { claimId, decision: 'confirm', revision: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.body.error.code).toBe('stale_revision');
    const ok = await call(ap, 'decide_claim', {
      claimId,
      decision: 'confirm',
      revision: edited.body.revision,
    });
    expect(ok.body.status).toBe('confirmed');
    // the confirmed claim is now visible to the confirmed-only search
    const found = await call(ap, 'search_career_evidence', {
      candidateId: DEMO_CANDIDATE_ID,
      query: 'PostgreSQL',
    });
    expect(found.body.claims.map((c: { id: string }) => c.id)).toContain(claimId);
    const rej = await call(ap, 'decide_claim', { claimId, decision: 'reject' });
    expect(rej.body.status).toBe('rejected');
    await call(ap, 'decide_claim', { claimId, decision: 'reopen' });
  });

  it('discards an unsaved interview; other candidates stay unreachable', async () => {
    const tmp = await call(rw, 'create_spoken_interview', {
      candidateId: DEMO_CANDIDATE_ID,
      language: 'fr',
      consent: true,
    });
    expect((await call(rw, 'delete_spoken_interview', { sessionId: tmp.body.id })).isError).toBe(false);
    expect((await call(rw, 'get_spoken_interview', { sessionId: tmp.body.id })).body.error.code).toBe(
      'not_found',
    );
    const other = await call(rw, 'list_claims', { candidateId: DEMO_CANDIDATE_B_ID });
    expect(other.body.error.code).toBe('not_found');
    const otherImport = await call(rw, 'import_resume_file', {
      candidateId: DEMO_CANDIDATE_B_ID,
      filename: 'x.txt',
      contentBase64: Buffer.from('hello world resume').toString('base64'),
    });
    expect(otherImport.body.error.code).toBe('not_found');
  });
});

describe('documents: edits, design, proposals, approval and final export', () => {
  let w: Conn;
  let ap: Conn;
  let fin: Conn;
  let docId: string;

  beforeAll(async () => {
    w = await connectWith([
      'documents:read',
      'documents:write',
      'proposals:write',
      'candidates:read',
      'render:draft',
    ]);
    ap = await connectWith(['documents:read', 'approve']);
    fin = await connectWith(['documents:read', 'export:final', 'approve']);
    docId = (await svc.documents.findMaster(owner, DEMO_CANDIDATE_ID))!.id;
  });

  it('direct edit uses the same revision rules; versions can be saved and restored', async () => {
    const cur = await call(w, 'get_document_content', { documentId: docId });
    const content = cur.body.content;
    content.header.location = 'Testville (synthetic)';
    const stale = await call(w, 'save_document_draft', {
      documentId: docId,
      revision: cur.body.revision + 5,
      content,
    });
    expect(stale.body.error.code).toBe('stale_revision');
    const saved = await call(w, 'save_document_draft', {
      documentId: docId,
      revision: cur.body.revision,
      content,
    });
    expect(saved.isError).toBe(false);
    expect(saved.body.revision).toBe(cur.body.revision + 1);
    // wrong candidate content is refused by the service
    const foreign = { ...content, candidateId: DEMO_CANDIDATE_B_ID };
    const refused = await call(w, 'save_document_draft', {
      documentId: docId,
      revision: saved.body.revision,
      content: foreign,
    });
    expect(refused.isError).toBe(true);

    const v = await call(w, 'save_document_version', { documentId: docId, label: 'Before design change' });
    expect(v.body.label).toBe('Before design change');
    const versions = await call(w, 'list_document_versions', { documentId: docId });
    expect(versions.body.versions.length).toBeGreaterThanOrEqual(2);
    expect(
      (await call(w, 'rename_document', { documentId: docId, title: 'Master resume (renamed)' })).body.ok,
    ).toBe(true);
  });

  it('previews and applies a design without touching content', async () => {
    const before = await call(w, 'get_document_content', { documentId: docId });
    const prev = await call(w, 'preview_design', { documentId: docId, templateId: 'index' });
    expect(prev.isError).toBe(false);
    expect(prev.body.pages).toBeGreaterThanOrEqual(1);
    expect((await svc.documents.get(owner, docId)).draftRevision).toBe(before.body.revision);
    const bad = await call(w, 'apply_document_design', {
      documentId: docId,
      revision: before.body.revision,
      style: { fontSizePt: 'huge' },
    });
    expect(bad.body.error.code).toBe('validation_failed');
    const applied = await call(w, 'apply_document_design', {
      documentId: docId,
      revision: before.body.revision,
      templateId: 'index',
    });
    expect(applied.isError).toBe(false);
    const after = await call(w, 'get_document_content', { documentId: docId });
    expect(after.body.content.style.templateId).toBe('index');
    expect(after.body.content.header).toEqual(before.body.content.header);
    const layout = await call(w, 'get_document_layout', { documentId: docId });
    expect(layout.body.pages).toBeGreaterThanOrEqual(1);
    const preset = await call(w, 'save_design_preset', {
      name: 'Synthetic preset',
      style: after.body.content.style,
    });
    expect(preset.isError).toBe(false);
    expect((await call(w, 'list_design_presets')).body.presets.length).toBeGreaterThan(0);
    expect((await call(w, 'delete_design_preset', { presetId: preset.body.id })).isError).toBe(false);
  });

  it('proposal resolution matches the UI path: stale proposals are refused, valid ones apply atomically', async () => {
    const doc = await call(w, 'get_document_content', { documentId: docId });
    const blocks = (await call(w, 'get_document', { documentId: docId })).body.blocks as Array<{
      id: string;
      text: string;
      locked: boolean;
    }>;
    const target = blocks.find((b) => !b.locked && b.text.length > 20 && !/\d/.test(b.text));
    expect(target).toBeTruthy();
    const claims = (await call(w, 'search_career_evidence', { candidateId: DEMO_CANDIDATE_ID, limit: 3 }))
      .body.claims;
    const propose = async (text: string, rev: number) =>
      call(w, 'propose_document_edit', {
        documentId: docId,
        baseRevision: rev,
        summary: 'Reword one line',
        edits: [{ blockId: target!.id, text, rationale: 'clarity', claimIds: [claims[0].id] }],
      });
    const p1 = await propose(`${target!.text} (reworded)`, doc.body.revision);
    const p2 = await propose(`${target!.text} (clearer)`, doc.body.revision);
    expect(p1.body.proposalId && p2.body.proposalId).toBeTruthy();
    expect(await toolNames(w)).not.toContain('resolve_proposal');

    const detail = await call(ap, 'get_proposal', { proposalId: p1.body.proposalId });
    expect(detail.body.operations.length).toBe(1);
    const dry = await call(ap, 'preview_proposal_acceptance', {
      proposalId: p1.body.proposalId,
      accept: [0],
    });
    expect(dry.isError).toBe(false);
    expect((await svc.documents.get(owner, docId)).draftRevision).toBe(doc.body.revision);

    // wrong base revision: the same stale_revision as calling the service directly, and nothing is applied
    const direct = await codeOf(
      svc.documents.resolveProposal(owner, p2.body.proposalId, {
        accept: [0],
        baseRevision: doc.body.revision + 9,
      }),
    );
    expect(direct.code).toBe('stale_revision');
    const viaMcp = await call(ap, 'resolve_proposal', {
      proposalId: p2.body.proposalId,
      accept: [0],
      baseRevision: doc.body.revision + 9,
    });
    expect(viaMcp.body.error.code).toBe('stale_revision');
    expect(viaMcp.body.error.message).toBe(direct.message);
    expect((await svc.documents.get(owner, docId)).draftRevision).toBe(doc.body.revision);

    const ok = await call(ap, 'resolve_proposal', {
      proposalId: p1.body.proposalId,
      accept: [0],
      baseRevision: doc.body.revision,
    });
    expect(ok.isError).toBe(false);
    expect(ok.body.status).toBe('applied');
    expect(ok.body.document.revision).toBe(doc.body.revision + 1);
    const after = (await call(w, 'get_document', { documentId: docId })).body.blocks.find(
      (b: { id: string }) => b.id === target!.id,
    );
    expect(after.text).toContain('(reworded)');
    // a proposal made against the old revision is now refused, exactly like the app
    const late = await call(ap, 'resolve_proposal', {
      proposalId: p2.body.proposalId,
      accept: [0],
      baseRevision: doc.body.revision + 1,
    });
    expect(late.isError).toBe(true);
    // rejecting never touches the document
    const p3 = await propose(`${target!.text} (tighter)`, doc.body.revision + 1);
    const rej = await call(ap, 'resolve_proposal', {
      proposalId: p3.body.proposalId,
      accept: [],
      baseRevision: doc.body.revision + 1,
    });
    expect(rej.body.status).toBe('rejected');
    expect((await svc.documents.get(owner, docId)).draftRevision).toBe(doc.body.revision + 1);
  });

  it('final export is blocked until the exact version is approved, and again after any change', async () => {
    const before = await call(fin, 'export_document_final', { documentId: docId, format: 'pdf' });
    expect(before.isError).toBe(true);
    expect(before.body.error.code).toBe('policy_blocked');
    // the same refusal as the direct service call
    expect((await codeOf(svc.documents.export(owner, docId, { format: 'pdf', final: true }))).code).toBe(
      'policy_blocked',
    );

    const cur = await call(w, 'get_document_content', { documentId: docId });
    const stale = await call(ap, 'approve_document', { documentId: docId, revision: cur.body.revision - 1 });
    expect(stale.body.error.code).toBe('stale_revision');
    const approved = await call(ap, 'approve_document', { documentId: docId, revision: cur.body.revision });
    expect(approved.isError).toBe(false);
    expect(approved.body.versionId).toBeTruthy();

    // a token with approve but not export:final cannot export final; draft export stays possible with render:draft
    const noFinal = await call(ap, 'export_document_final', { documentId: docId, format: 'pdf' });
    expect(noFinal.isError).toBe(true);
    const draft = await call(w, 'render_draft_preview', { documentId: docId, format: 'md' });
    expect(draft.body.approval).toBe('draft');

    const fileOut = await call(fin, 'export_document_final', { documentId: docId, format: 'pdf' });
    expect(fileOut.isError).toBe(false);
    expect(fileOut.body.approval).toBe('final');
    expect(fileOut.body.parserStatus).not.toBe('fail');
    const whole = Buffer.from(fileOut.body.contentBase64, 'base64');
    expect(whole.subarray(0, 4).toString()).toBe('%PDF');
    expect(createHash('sha256').update(whole).digest('hex')).toBe(fileOut.body.checksum);

    // reading the same file in small chunks reassembles to the same bytes
    const parts: Buffer[] = [];
    let offset: number | null = 0;
    let guard = 0;
    while (offset !== null && guard++ < 400) {
      const c: { body: { contentBase64: string; nextOffset: number | null } } = await call(
        fin,
        'download_file',
        {
          artifactId: fileOut.body.artifactId,
          offset,
          length: 20_000,
        },
      );
      parts.push(Buffer.from(c.body.contentBase64, 'base64'));
      offset = c.body.nextOffset;
    }
    expect(Buffer.concat(parts).equals(whole)).toBe(true);
    // a draft-only token cannot read a FINAL file
    const denied = await call(w, 'download_file', { artifactId: fileOut.body.artifactId });
    expect(denied.isError).toBe(true);
    expect((await call(w, 'list_document_files', { documentId: docId })).body.files.length).toBeGreaterThan(
      0,
    );

    // any change returns the document to draft and blocks final export again
    const c2 = await call(w, 'get_document_content', { documentId: docId });
    c2.body.content.header.location = 'Changed after approval';
    await call(w, 'save_document_draft', {
      documentId: docId,
      revision: c2.body.revision,
      content: c2.body.content,
    });
    const again = await call(fin, 'export_document_final', { documentId: docId, format: 'pdf' });
    expect(again.body.error.code).toBe('policy_blocked');
  }, 120_000);

  it('another candidate documents are unreachable', async () => {
    const bDoc = (await svc.documents.findMaster(owner, DEMO_CANDIDATE_B_ID))!;
    for (const [tool, args] of [
      ['get_document_content', { documentId: bDoc.id }],
      ['save_document_version', { documentId: bDoc.id }],
      ['approve_document', { documentId: bDoc.id, revision: 1 }],
      ['export_document_final', { documentId: bDoc.id, format: 'pdf' }],
      ['create_master_resume', { candidateId: DEMO_CANDIDATE_B_ID }],
    ] as const) {
      const conn = tool === 'approve_document' ? ap : tool === 'export_document_final' ? fin : w;
      expect((await call(conn, tool, { ...args })).body.error.code, tool).toBe('not_found');
    }
  });
});

describe('questions, answers, letter and packet', () => {
  let w: Conn;
  let ap: Conn;
  let fin: Conn;
  let applicationId: string;
  let sensitiveQ: string;
  let limitedQ: string;

  beforeAll(async () => {
    w = await connectWith(['jobs:read', 'applications:write', 'documents:read']);
    ap = await connectWith(['jobs:read', 'approve']);
    fin = await connectWith(['jobs:read', 'export:final']);
    const imp = await call(w, 'create_application', { candidateId: DEMO_CANDIDATE_ID, text: POSTING });
    applicationId = imp.body.id;
  });

  it('pastes questions, classifies them and enforces answer limits without truncating', async () => {
    const r = await call(w, 'add_questions_from_text', {
      applicationId,
      text: 'Are you legally authorized to work in the UK?\nWhat are your salary expectations?',
    });
    expect(r.body.created).toBe(2);
    const one = await call(w, 'add_question', {
      applicationId,
      text: 'Why do you want to work here?',
      type: 'motivation',
      limits: { maxChars: 20, countMode: 'codepoints' },
    });
    limitedQ = one.body.id;
    const list = await call(w, 'list_questions', { applicationId });
    const sens = list.body.questions.find((q: { question: string }) => /authorized/.test(q.question));
    expect(sens.requiresConfirmation).toBe(true);
    sensitiveQ = sens.id;

    const long = 'This text is far longer than the twenty characters allowed.';
    const saved = await call(w, 'save_answer', { questionId: limitedQ, value: long });
    expect(saved.body.answer.status).toBe('invalid');
    expect(saved.body.answer.value).toBe(long); // never truncated
    const approve = await call(ap, 'approve_answer', { questionId: limitedQ });
    expect(approve.isError).toBe(true);
    expect(approve.body.error.code).toBe('policy_blocked');
  });

  it('a sensitive answer needs an explicit, restated confirm by an approver', async () => {
    const saved = await call(w, 'save_answer', {
      questionId: sensitiveQ,
      value: 'Yes, I have the right to work in the UK.',
    });
    expect(saved.body.answer.status).toBe('needs_confirmation');
    expect(await toolNames(w)).not.toContain('confirm_answer');
    // the service refuses it for a token without approve even if called directly
    expect((await codeOf(svc.copilot.questions.confirm(w.actor, sensitiveQ))).code).toBe('forbidden');
    // cannot approve before confirming
    expect((await call(ap, 'approve_answer', { questionId: sensitiveQ })).body.error.code).toBe(
      'policy_blocked',
    );
    // a restatement of a different fact is refused
    const wrong = await call(ap, 'confirm_answer', {
      questionId: sensitiveQ,
      confirm: 'No, I need sponsorship.',
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.body.error.code).toBe('validation_failed');
    const ok = await call(ap, 'confirm_answer', {
      questionId: sensitiveQ,
      confirm: 'Yes, I have the right to work in the UK.',
    });
    expect(ok.body.answer.status).toBe('ready');
    const approved = await call(ap, 'approve_answer', { questionId: sensitiveQ });
    expect(approved.body.answer.status).toBe('approved');
    expect((await call(ap, 'get_packet_answers_text', { applicationId })).body.count).toBe(1);
    // editing an approved answer drops it back out of the approved set
    await call(w, 'save_answer', {
      questionId: sensitiveQ,
      value: 'Yes, I can work in the UK without sponsorship.',
    });
    expect((await call(ap, 'get_packet_answers_text', { applicationId })).body.count).toBe(0);
  });

  it('creates the letter, adds a confirmed fact and reports the packet preflight as blocked', async () => {
    const letter = await call(w, 'create_letter', { applicationId });
    expect(letter.body.documentId).toBeTruthy();
    expect(
      (await call(w, 'add_letter_fact', { applicationId, text: 'The recruiter is Priya Raman.' })).body
        .userTexts,
    ).toContain('The recruiter is Priya Raman.');
    const state = await call(w, 'get_letter_state', { applicationId });
    expect(state.body.document.id).toBe(letter.body.documentId);
    const pre = await call(w, 'get_packet_preflight', { applicationId });
    expect(pre.body.blocked).toBe(true);
    expect((await call(w, 'check_application_consistency', { applicationId })).body.findings).toBeDefined();
  });

  it('the packet cannot be built while blocked, with the same refusal as the service', async () => {
    const viaMcp = await call(fin, 'build_application_packet', { applicationId });
    expect(viaMcp.isError).toBe(true);
    expect(viaMcp.body.error.code).toBe('policy_blocked');
    expect((await codeOf(svc.copilot.packet.build(owner, applicationId))).code).toBe('policy_blocked');
    expect(await toolNames(w)).not.toContain('build_application_packet');
    expect((await call(fin, 'build_combined_pdf', { applicationId })).body.error.code).toBe('policy_blocked');
    expect((await call(w, 'list_packets', { applicationId })).body.packets).toEqual([]);
  });

  it('other candidates applications are unreachable', async () => {
    const bApp = await bApplication();
    for (const [conn, tool, args] of [
      [w, 'list_questions', { applicationId: bApp.id }],
      [w, 'add_question', { applicationId: bApp.id, text: 'x?' }],
      [w, 'create_letter', { applicationId: bApp.id }],
      [fin, 'build_application_packet', { applicationId: bApp.id }],
      [ap, 'confirm_letter_context', { applicationId: bApp.id }],
    ] as const) {
      expect((await call(conn, tool, { ...args })).body.error.code, tool).toBe('not_found');
    }
  });
});

describe('radar', () => {
  let w: Conn;
  let setId: string;
  const P1 = 'Alpha Engineer\nCompany: Fictional Alpha Ltd\n\nRequirements\n- Python\n- Docker';
  const P2 = 'Beta Engineer\nCompany: Fictional Beta Ltd\n\nRequirements\n- Python\n- Kubernetes';

  beforeAll(async () => {
    w = await connectWith(['jobs:read', 'radar:write']);
  });

  it('creates a set, imports pasted postings in bulk, analyzes and creates an application explicitly', async () => {
    const created = await call(w, 'create_radar_set', {
      candidateId: DEMO_CANDIDATE_ID,
      name: 'Synthetic radar',
    });
    setId = created.body.id;
    const imp = await call(w, 'import_radar_postings', {
      setId,
      mode: 'paste',
      text: `${P1}\n---\n${P2}\n---\n${P1}`,
    });
    expect(imp.body.added).toBe(2);
    expect(imp.body.duplicates).toBe(1);
    const urls = await call(w, 'import_radar_postings', {
      setId,
      mode: 'urls',
      text: 'http://127.0.0.1:9/x',
    });
    expect(urls.body.failed).toBe(1); // per-item error, never the whole call
    const set = await call(w, 'get_radar_set', { setId });
    expect(set.body.postings.length).toBe(2);
    expect(set.body.postings[0].untrustedExcerpt).toContain('Engineer');
    const analysis = await call(w, 'analyze_radar_set', { setId });
    expect(analysis.isError).toBe(false);
    const jobId = set.body.postings[0].jobId;
    const app = await call(w, 'create_application_from_radar_job', { setId, jobId });
    expect(app.body.created).toBe(true);
    const again = await call(w, 'create_application_from_radar_job', { setId, jobId });
    expect(again.body).toMatchObject({ created: false, applicationId: app.body.applicationId });
    expect((await call(w, 'rename_radar_set', { setId, name: 'Renamed radar' })).body.name).toBe(
      'Renamed radar',
    );
    expect(
      (await call(w, 'remove_radar_posting', { setId, jobId: set.body.postings[1].jobId })).body.ok,
    ).toBe(true);
    expect(
      (await call(w, 'list_radar_sets', { candidateId: DEMO_CANDIDATE_ID })).body.sets.map(
        (s: { id: string }) => s.id,
      ),
    ).toContain(setId);
  });

  it('a token for candidate B cannot see or touch candidate A sets; no scope, no tool', async () => {
    const b = await connectWith(['jobs:read', 'radar:write'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(b, 'get_radar_set', { setId })).body.error.code).toBe('not_found');
    expect((await call(b, 'delete_radar_set', { setId })).body.error.code).toBe('not_found');
    expect((await call(b, 'import_radar_postings', { setId, mode: 'paste', text: P1 })).body.error.code).toBe(
      'not_found',
    );
    expect((await call(b, 'list_radar_sets', { candidateId: DEMO_CANDIDATE_ID })).body.error.code).toBe(
      'not_found',
    );
    const readOnly = await connectWith(['jobs:read']);
    expect(await toolNames(readOnly)).not.toContain('create_radar_set');
    expect((await call(w, 'delete_radar_set', { setId })).body.ok).toBe(true);
  });
});

describe('privacy: export, budget and two-step deletion', () => {
  let candidateId: string;
  let p: Conn;

  beforeAll(async () => {
    const c = await svc.candidates.create(owner, {
      displayName: 'Delete Me Sample',
      locale: 'en-GB',
      contact: { links: [] },
    });
    candidateId = c.id;
    p = await connectWith(['candidates:read', 'privacy', 'workspace:read'], [candidateId]);
  });

  it('reads the budget and usage', async () => {
    const r = await call(p, 'get_budget_and_usage');
    expect(r.isError).toBe(false);
    expect(r.body).toHaveProperty('limits');
    expect(r.body).toHaveProperty('usage');
  });

  it('exports one candidate as a ZIP in chunks that only the creating token can continue', async () => {
    const first = await call(p, 'export_candidate_data', { candidateId, format: 'zip' });
    expect(first.isError).toBe(false);
    expect(first.body.filename).toMatch(/export\.zip$/);
    const bytes: Buffer[] = [Buffer.from(first.body.contentBase64, 'base64')];
    let next = first.body.nextOffset as number | null;
    while (next !== null) {
      const c = await call(p, 'read_candidate_export', { exportId: first.body.exportId, offset: next });
      bytes.push(Buffer.from(c.body.contentBase64, 'base64'));
      next = c.body.nextOffset;
    }
    expect(Buffer.concat(bytes).length).toBe(first.body.sizeBytes);
    expect(Buffer.concat(bytes).subarray(0, 2).toString()).toBe('PK');
    const other = await connectWith(['privacy'], [DEMO_CANDIDATE_ID]);
    expect(
      (await call(other, 'read_candidate_export', { exportId: first.body.exportId })).body.error.code,
    ).toBe('not_found');
    expect((await call(other, 'export_candidate_data', { candidateId })).body.error.code).toBe('not_found');
    const json = await call(p, 'export_candidate_data', { candidateId, format: 'json' });
    expect(Buffer.from(json.body.contentBase64, 'base64').toString()).toContain('Delete Me Sample');
  });

  it('deletion is two steps: dry run with a token, then the exact name', async () => {
    const dry = await call(p, 'request_candidate_deletion', { candidateId });
    expect(dry.isError).toBe(false);
    expect(dry.body.irreversible).toBe(true);
    expect((await svc.candidates.get(owner, candidateId)).displayName).toBe('Delete Me Sample'); // nothing deleted yet
    const wrongName = await call(p, 'delete_candidate', {
      candidateId,
      confirmationToken: dry.body.confirmationToken,
      confirmName: 'delete me sample',
    });
    expect(wrongName.body.error.code).toBe('forbidden');
    const wrongToken = await call(p, 'delete_candidate', {
      candidateId,
      confirmationToken: 'x'.repeat(30),
      confirmName: 'Delete Me Sample',
    });
    expect(wrongToken.body.error.code).toBe('forbidden');
    const done = await call(p, 'delete_candidate', {
      candidateId,
      confirmationToken: dry.body.confirmationToken,
      confirmName: 'Delete Me Sample',
    });
    expect(done.isError).toBe(false);
    expect((await codeOf(svc.candidates.get(owner, candidateId))).code).toBe('not_found');
    // the candidate is gone, and so is the token that was limited to it; a replay of the single-use token is refused
    expect(
      (
        await codeOf(
          svc.privacy.deleteCandidate(owner, candidateId, {
            confirmationToken: dry.body.confirmationToken,
            confirmName: 'Delete Me Sample',
          }),
        )
      ).code,
    ).toBe('not_found');
    expect(
      (await call(p, 'get_budget_and_usage').catch((e: Error) => ({ isError: true, body: e.message })))
        .isError,
    ).toBe(true);
  }, 60_000);

  it('demo candidates cannot be deleted and tokens without privacy never see these tools', async () => {
    const all = await connectWith(['privacy'], [DEMO_CANDIDATE_ID]);
    expect(
      (await call(all, 'request_candidate_deletion', { candidateId: DEMO_CANDIDATE_ID })).body.error.code,
    ).toBe('forbidden');
    const noPrivacy = await connectWith(['candidates:read', 'approve', 'export:final', 'documents:write']);
    const names = await toolNames(noPrivacy);
    for (const n of [
      'export_candidate_data',
      'request_candidate_deletion',
      'delete_candidate',
      'read_candidate_export',
    ])
      expect(names).not.toContain(n);
  });
});

describe('skills registry', () => {
  const SKILL = `---\nname: synthetic-style-check\ndescription: Checks a synthetic sentence for passive voice.\n---\n\n# Synthetic style check\n\nRead the sentence and report passive voice. Do not invent facts.\n`;

  it('imports without enabling, and enabling is an approval with the same checks as the app', async () => {
    const w = await connectWith(['workspace:read', 'skills:write']);
    const prev = await call(w, 'preview_skill_import', { source: { kind: 'markdown', text: SKILL } });
    expect(prev.isError).toBe(false);
    const imported = await call(w, 'import_skills', { source: { kind: 'markdown', text: SKILL } });
    expect(imported.isError).toBe(false);
    const listed = await call(w, 'list_skills', { query: 'synthetic' });
    const skill = listed.body.skills.find((s: { slug: string }) => /synthetic-style-check/.test(s.slug));
    expect(skill).toBeTruthy();
    expect(skill.status).not.toBe('enabled'); // nothing is enabled by import
    expect(await toolNames(w)).not.toContain('enable_skill');
    expect((await codeOf(svc.skills.enable(w.actor, skill.id))).code).toBe('forbidden');
    expect((await call(w, 'list_skill_packs')).isError).toBe(false);
    expect((await call(w, 'get_skill', { skillId: skill.id })).isError).toBe(false);

    const ap = await connectWith(['workspace:read', 'approve']);
    // an imported skill with findings is quarantined: enabling is refused exactly like in the app until acknowledged
    const refused = await call(ap, 'enable_skill', { skillId: skill.id });
    expect(refused.isError).toBe(true);
    expect(refused.body.error.code).toBe('conflict');
    expect((await call(ap, 'acknowledge_skill_findings', { skillId: skill.id })).isError).toBe(false);
    const en = await call(ap, 'enable_skill', { skillId: skill.id });
    expect(en.isError).toBe(false);
    expect(
      (await call(ap, 'list_skills', { status: 'enabled', query: 'synthetic' })).body.skills.some(
        (x: { id: string }) => x.id === skill.id,
      ),
    ).toBe(true);
    expect((await call(ap, 'disable_skill', { skillId: skill.id })).isError).toBe(false);
  });
});

describe('audit', () => {
  it('records privileged calls with the token label', async () => {
    const rows = await svc.db.select().from(auditEvents);
    const viaToken = rows.filter(
      (r) => (r.meta as { via?: string } | null)?.via === 'MCP token studio agent',
    );
    const actions = new Set(viaToken.map((r) => r.action));
    for (const a of [
      'proposal.resolve',
      'document.approve',
      'document.export',
      'claim.confirm',
      'application.status',
    ])
      expect(actions, a).toContain(a);
    expect([...actions].some((a) => a.startsWith('mcp.tool.'))).toBe(true);
  });
});
