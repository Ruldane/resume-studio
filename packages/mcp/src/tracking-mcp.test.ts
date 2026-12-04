/**
 * MCP parity for application tracking and the app's working views (ADR-0012): recruiter contact and results, interview
 * prep and follow-up notes, copilot conversations, runs waiting on the user, the overview, document browsing, versions,
 * checks and creation. Every tool calls the service the app calls. Synthetic demo data only; no model, no network.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { applicationNotes } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import {
  type Actor,
  createMemoryStorage,
  createServices,
  type McpScope,
  type Services,
} from '@resume-studio/services';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemo } from '../../services/src/seed';
import { createMcpHttpHandler } from './http';

const ENDPOINT = 'http://localhost:3000/api/mcp';
const READ: McpScope[] = ['candidates:read', 'jobs:read', 'documents:read', 'workspace:read'];
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const POSTING = `Data Engineer
Company: Fictional Tracking Ltd
Location: Remote

Requirements
- Python
- PostgreSQL
`;

type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: (req: Request) => Promise<Response>;
let appId: string;

async function connectWith(scopes: McpScope[], candidateIds: string[] = [DEMO_CANDIDATE_ID]) {
  const { token } = await svc.mcpTokens.create(owner, { label: 'tracking agent', scopes, candidateIds });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as CallResult;
  const raw = res.content[0]?.text ?? '{}';
  // biome-ignore lint/suspicious/noExplicitAny: test helper returns untyped JSON
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    body = { error: { code: 'protocol', message: raw } };
  }
  return { isError: res.isError === true, body };
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db);
  owner = (await svc.auth.resolveSession((await svc.auth.enterDemo()).token))!;
  handler = createMcpHttpHandler(svc);
  appId = (await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: POSTING })).id;
}, 120_000);
afterAll(async () => {
  await close?.();
});

describe('application tracking', () => {
  it('records that a recruiter got in touch and counts it as an answer in the results', async () => {
    const c = await connectWith([...READ, 'applications:write', 'approve']);
    expect((await call(c, 'mark_application_applied', { applicationId: appId, confirm: true })).isError).toBe(
      false,
    );
    const before = (await call(c, 'get_application_results', { candidateId: DEMO_CANDIDATE_ID })).body;

    const set = await call(c, 'set_application_status', { applicationId: appId, status: 'contacted' });
    expect(set.isError).toBe(false);

    const after = (await call(c, 'get_application_results', { candidateId: DEMO_CANDIDATE_ID })).body;
    expect(after.responded).toBe(before.responded + 1);
    expect(after.interviews).toBe(before.interviews);
    expect(after.followUps.map((f: { id: string }) => f.id)).not.toContain(appId);
    const overview = (await call(c, 'get_candidate_overview', { candidateId: DEMO_CANDIDATE_ID })).body;
    expect(
      overview.pipeline.groups.find((g: { key: string }) => g.key === 'contacted').count,
    ).toBeGreaterThan(0);
  });
});

describe('interview log', () => {
  it('logs, reads, updates, summarises and deletes interviews with the right scopes', async () => {
    const id = (await svc.jobs.createApplication(owner, { candidateId: DEMO_CANDIDATE_ID, text: POSTING }))
      .id;
    const reader = await connectWith(READ);
    expect(
      (await call(reader, 'log_application_interview', { applicationId: id, kind: 'technical' })).isError,
    ).toBe(true);

    const c = await connectWith([...READ, 'applications:write', 'approve']);
    const applied = await call(c, 'mark_application_applied', {
      applicationId: id,
      confirm: true,
      appliedOn: '2026-11-20',
    });
    expect(applied.body.appliedAt).toBe('2026-11-20T12:00:00.000Z');

    const logged = await call(c, 'log_application_interview', {
      applicationId: id,
      kind: 'hiring_manager',
      format: 'video',
      scheduledAt: '2026-12-11T14:00:00+01:00',
      prepNotes: 'Synthetic prep.',
    });
    expect(logged.isError).toBe(false);
    expect(logged.body.applicationStatus).toBe('interviewing');
    const interviewId = logged.body.interview.id as string;

    const updated = await call(c, 'update_application_interview', {
      interviewId,
      status: 'done',
      selfRating: 4,
      strengths: ['Clear examples'],
      improvements: ['Shorter answers'],
      questions: [{ question: 'Why this team?', went: 'poorly' }],
    });
    expect(updated.body).toMatchObject({ prepNotes: 'Synthetic prep.', status: 'done', selfRating: 4 });

    const listed = await call(reader, 'list_application_interviews', { applicationId: id });
    expect(listed.body.items.map((i: { id: string }) => i.id)).toEqual([interviewId]);
    const all = await call(reader, 'list_candidate_interviews', { candidateId: DEMO_CANDIDATE_ID });
    expect(all.body.items.map((i: { id: string }) => i.id)).toContain(interviewId);
    const insights = (await call(reader, 'get_interview_insights', { candidateId: DEMO_CANDIDATE_ID })).body;
    expect(insights.strengths).toContainEqual({ text: 'Clear examples', count: 1 });
    expect(insights.toPractise.map((q: { question: string }) => q.question)).toContain('Why this team?');

    const other = await connectWith([...READ, 'applications:write'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'get_application_interview', { interviewId })).isError).toBe(true);

    expect((await call(c, 'delete_application_interview', { interviewId })).isError).toBe(false);
    expect((await call(reader, 'get_application_interview', { interviewId })).body.error.code).toBe(
      'not_found',
    );
  });
});

describe('interview prep and follow-up notes', () => {
  it('lists, reads and deletes the notes of an application; deleting needs ai:run', async () => {
    const [note] = await svc.db
      .insert(applicationNotes)
      .values({
        workspaceId: owner.workspaceId,
        candidateId: DEMO_CANDIDATE_ID,
        applicationId: appId,
        kind: 'follow_up',
        title: 'Synthetic follow-up',
        body: { subject: 'Following up', text: 'Synthetic body.' },
      })
      .returning({ id: applicationNotes.id });
    const reader = await connectWith(READ);
    const listed = await call(reader, 'list_career_notes', { applicationId: appId, kind: 'follow_up' });
    expect(listed.body.items.map((n: { id: string }) => n.id)).toContain(note!.id);
    expect((await call(reader, 'get_career_note', { noteId: note!.id })).body.title).toBe(
      'Synthetic follow-up',
    );
    expect((await call(reader, 'delete_career_note', { noteId: note!.id })).isError).toBe(true);

    const writer = await connectWith([...READ, 'ai:run']);
    expect((await call(writer, 'delete_career_note', { noteId: note!.id })).isError).toBe(false);
    expect((await call(reader, 'list_career_notes', { applicationId: appId })).body.items).toEqual([]);
  });
});

describe('copilot conversations', () => {
  it('creates, lists, reads, renames and archives a conversation with ai:run only', async () => {
    const reader = await connectWith(READ);
    expect((await call(reader, 'create_conversation', { candidateId: DEMO_CANDIDATE_ID })).isError).toBe(
      true,
    );

    const c = await connectWith([...READ, 'ai:run']);
    const created = await call(c, 'create_conversation', {
      candidateId: DEMO_CANDIDATE_ID,
      applicationId: appId,
    });
    expect(created.isError).toBe(false);
    const id = created.body.id as string;
    const listed = await call(c, 'list_conversations', { candidateId: DEMO_CANDIDATE_ID });
    expect(listed.body.items.map((x: { id: string }) => x.id)).toContain(id);
    const renamed = await call(c, 'update_conversation', { conversationId: id, title: 'Tracking chat' });
    expect(renamed.isError).toBe(false);
    expect((await call(c, 'get_conversation', { conversationId: id })).body.conversation.title).toBe(
      'Tracking chat',
    );
    expect((await call(c, 'update_conversation', { conversationId: id, archived: true })).isError).toBe(
      false,
    );
  });

  it('a token limited to another candidate cannot open this conversation', async () => {
    const c = await connectWith([...READ, 'ai:run']);
    const id = (await call(c, 'create_conversation', { candidateId: DEMO_CANDIDATE_ID })).body.id;
    const other = await connectWith([...READ, 'ai:run'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'get_conversation', { conversationId: id })).isError).toBe(true);
    expect(
      (await call(other, 'post_conversation_message', { conversationId: id, content: 'Hello' })).isError,
    ).toBe(true);
  });
});

describe('runs waiting on the user', () => {
  it('lists runs and reaches answer, cancel and resume (an unknown run is not found)', async () => {
    const c = await connectWith([...READ, 'ai:run']);
    expect(Array.isArray((await call(c, 'list_runs', { candidateId: DEMO_CANDIDATE_ID })).body.items)).toBe(
      true,
    );
    for (const [name, args] of [
      ['answer_run_question', { runId: UNKNOWN, nodeId: 'n1', answer: 'Yes' }],
      ['cancel_run', { runId: UNKNOWN }],
      ['resume_run', { runId: UNKNOWN }],
    ] as const) {
      const r = await call(c, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.body.error.code, name).toBe('not_found');
    }
  });
});

describe('model task progress', () => {
  it('follows tasks to their outcome; unknown tasks report nothing pending', async () => {
    const c = await connectWith([...READ, 'model:work']);
    const r = await call(c, 'get_model_task_progress', { taskIds: [UNKNOWN] });
    expect(r.body).toEqual({ done: true, pendingTaskIds: [], outcome: null });
  });
});

describe('workspace views and documents', () => {
  it('reads the overview, evidence counts, jobs and the evidence ranked for an application', async () => {
    const c = await connectWith(READ);
    expect((await call(c, 'get_evidence_counts', { candidateId: DEMO_CANDIDATE_ID })).isError).toBe(false);
    const jobs = await call(c, 'list_jobs');
    expect(jobs.body.items.some((j: { company: string }) => j.company === 'Fictional Tracking Ltd')).toBe(
      true,
    );
    const ctx = await call(c, 'get_application_evidence', { applicationId: appId });
    expect(Array.isArray(ctx.body.claims)).toBe(true);
    const other = await connectWith(READ, [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'get_candidate_overview', { candidateId: DEMO_CANDIDATE_ID })).isError).toBe(
      true,
    );
  });

  it('finds the master, browses, checks, versions and creates documents', async () => {
    const c = await connectWith([...READ, 'documents:write']);
    const master = (await call(c, 'get_master_resume', { candidateId: DEMO_CANDIDATE_ID })).body;
    expect(master.id).toBeTruthy();
    const browsed = await call(c, 'search_documents', { candidateId: DEMO_CANDIDATE_ID, type: 'master' });
    expect(browsed.body.items.map((d: { id: string }) => d.id)).toContain(master.id);

    const review = await call(c, 'check_document', { documentId: master.id });
    expect(review.isError).toBe(false);
    expect(Array.isArray(review.body.findings)).toBe(true);

    const saved = await call(c, 'save_document_version', {
      documentId: master.id,
      label: 'Synthetic snapshot',
    });
    expect(saved.isError).toBe(false);
    const versions = (await call(c, 'list_document_versions', { documentId: master.id })).body;
    const versionId = versions.versions[0].id as string;
    expect((await call(c, 'get_document_version', { documentId: master.id, versionId })).isError).toBe(false);

    const full = await svc.documents.get(owner, master.id);
    const created = await call(c, 'create_document', {
      candidateId: DEMO_CANDIDATE_ID,
      kind: 'resume',
      title: 'Synthetic copy',
      content: full.content,
      baseDocumentId: master.id,
    });
    expect(created.isError).toBe(false);

    const reader = await connectWith(READ);
    expect(
      (
        await call(reader, 'create_document', {
          candidateId: DEMO_CANDIDATE_ID,
          kind: 'resume',
          title: 'Refused',
          content: full.content,
        })
      ).isError,
    ).toBe(true);
  });
});
