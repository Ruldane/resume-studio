/**
 * MCP parity wave (ADR-0012, "Not done" list): career lenses, proof project reads and cleanup, profile document read,
 * interview simulation list and proposed facts, spoken interview audio and extraction, design comparison and PDF
 * reconstruction, confirmed screenshot questions and the packet file-name preview. Every tool calls the service method the
 * web route calls; these tests check it works with its scope, is hidden and refused without it, and cannot reach another
 * candidate. Synthetic data only; scripted model, fake transcriber, injected GitHub fetch.
 */
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createFakeTranscriber, TranscriberError } from '@resume-studio/ai';
import { scriptedModel } from '@resume-studio/ai/testing';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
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
type CallResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let handler: (req: Request) => Promise<Response>;
let appId: string;
let masterId: string;

const COURSE = `Cloud Native Fundamentals
Module 1: Containers and images
Module 2: Deploying workloads on Kubernetes
`;

const plan = () =>
  JSON.stringify({
    title: 'Deploy a small API on a local Kubernetes cluster',
    goal: 'Package a small HTTP service and deploy it to a local kind cluster.',
    scope: { included: ['One service'], excluded: ['Cloud providers'] },
    steps: [
      { title: 'Containerise', detail: 'Write the Dockerfile.', hours: 2 },
      { title: 'Manifests', detail: 'Deployment and Service.', hours: 3 },
      { title: 'Deploy', detail: 'Apply to kind.', hours: 2 },
    ],
    estimatedHours: 7,
    repoName: 'kind-api-deploy',
    repoTree: ['README.md', 'app/', 'app/main.py', 'k8s/deployment.yaml'],
    readmeOutline: [
      { heading: 'Goal', points: [] },
      { heading: 'Run', points: [] },
      { heading: 'Notes', points: [] },
    ],
    doneCriteria: ['The smoke test passes', 'The README explains every command'],
    demonstrates: 'A reviewer can run the smoke test.',
    buildsOnClaimIds: [],
  });

const model = scriptedModel([
  (_n, { prompt }) => {
    const t = JSON.stringify(prompt);
    if (t.includes('(interview_question v1)'))
      return JSON.stringify({ question: 'Tell me about a project?' });
    if (t.includes('(interview_evaluate v1)'))
      return JSON.stringify({
        supported: [],
        unsupported: [
          {
            statement: 'I mentored two junior engineers.',
            issue: 'not_in_evidence',
            note: 'Not in profile.',
          },
        ],
        missing: [],
        starRewrite: null,
        tips: [],
      });
    if (t.includes('(learning_extract v1)')) return JSON.stringify({ facts: [] });
    if (t.includes('(proof_project_plan v1)')) return plan();
    if (t.includes('(spoken_fact_extraction v1)')) return JSON.stringify({ facts: [] });
    return new Error('unexpected operation');
  },
]);

const githubFetch = async (url: string) => {
  const ok = (json: unknown, status = 200) => {
    const body = new TextEncoder().encode(JSON.stringify(json));
    return { status, contentType: 'application/json', body, text: () => new TextDecoder().decode(body) };
  };
  if (url.includes('/readme'))
    return ok({
      path: 'README.md',
      sha: 'abc',
      encoding: 'base64',
      content: Buffer.from(
        '# kind-api-deploy\nDeploys a small service to a local Kubernetes cluster.\n',
      ).toString('base64'),
    });
  if (url.includes('/contents/'))
    return ok([
      { name: 'k8s', type: 'dir' },
      { name: 'README.md', type: 'file' },
    ]);
  if (url.includes('/commits')) return ok([{ sha: '0123456789abcdef0123456789abcdef01234567' }]);
  if (url.includes('/repos/octo-demo/'))
    return ok({
      full_name: 'octo-demo/kind-api-deploy',
      language: 'Python',
      topics: ['kubernetes'],
      default_branch: 'main',
      fork: false,
      private: false,
      description: 'Demo',
    });
  return ok({}, 404);
};

const webm = (tag: number, size = 64) => {
  const b = new Uint8Array(size);
  b.set([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, tag], 0);
  return b;
};
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

async function connectWith(scopes: McpScope[], candidateIds: string[] = [DEMO_CANDIDATE_ID]) {
  const { token } = await svc.mcpTokens.create(owner, { label: 'parity agent', scopes, candidateIds });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => handler(new Request(url as string, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  const actor = (await svc.mcpTokens.authenticate(token))!.actor;
  return { client, actor };
}
type Conn = Awaited<ReturnType<typeof connectWith>>;

async function call(c: Conn, name: string, args: Record<string, unknown> = {}) {
  const res = (await c.client.callTool({ name, arguments: args })) as CallResult;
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
const names = async (c: Conn) => (await c.client.listTools()).tools.map((t) => t.name);

async function codeOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

/** A token without the scope neither lists the tool nor can call it. */
async function expectHidden(c: Conn, tool: string, args: Record<string, unknown>) {
  expect(await names(c)).not.toContain(tool);
  expect((await call(c, tool, args)).isError).toBe(true);
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage(), {
    secretBox: box,
    copilot: { adapterOptions: { modelFactory: () => model.model } },
    voice: {
      transcriber: createFakeTranscriber((audio) => {
        if (audio.bytes[8] === 9)
          throw new TranscriberError('unavailable', 'The transcriber could not be reached.');
        return {
          text: 'x',
          segments: [{ startMs: 0, endMs: 3000, text: 'I worked on reporting for three years.' }],
        };
      }),
    },
    evidence: { fetch: githubFetch as never },
  });
  await seedDemo(h.db);
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  await svc.providers.create(owner, {
    label: 'Mock provider',
    providerType: 'openai_compatible',
    baseUrl: 'https://llm.example.com/v1',
    model: 'mock-model-a',
    apiKey: 'sk-test-0123456789abcdef',
    dataConsent: true,
  });
  appId = (await svc.jobs.listApplications(owner, { candidateId: DEMO_CANDIDATE_ID }))[0]!.id;
  masterId = (await svc.documents.findMaster(owner, DEMO_CANDIDATE_ID))!.id;
  handler = createMcpHttpHandler(svc);
}, 180_000);
afterAll(async () => {
  await close?.();
});

describe('career lenses', () => {
  it('create, update and archive with profile:write; refused without it or for another candidate', async () => {
    const writer = await connectWith(['profile:write']);
    const created = await call(writer, 'create_career_lens', {
      candidateId: DEMO_CANDIDATE_ID,
      title: 'Platform lens',
      positioning: 'Platform and reliability work.',
      targetRoles: ['Platform Engineer'],
      emphasizedSkills: ['Kubernetes'],
    });
    expect(created.isError).toBe(false);
    expect(created.body.title).toBe('Platform lens');
    expect(created.body.isDefault).toBe(false);

    const updated = await call(writer, 'update_career_lens', {
      profileId: created.body.id,
      revision: created.body.revision,
      positioning: 'Reliability first.',
    });
    expect(updated.isError).toBe(false);
    expect(updated.body.positioning).toBe('Reliability first.');
    expect(updated.body.targetRoles).toEqual(['Platform Engineer']);
    expect(updated.body.emphasizedSkills).toEqual(['Kubernetes']);
    expect(updated.body.revision).toBe(created.body.revision + 1);
    const stale = await call(writer, 'update_career_lens', {
      profileId: created.body.id,
      revision: created.body.revision,
      title: 'Old',
    });
    expect(stale.body.error.code).toBe('stale_revision');

    const archived = await call(writer, 'archive_career_lens', { profileId: created.body.id });
    expect(archived.isError).toBe(false);
    const lenses = await svc.candidates.listProfiles(owner, DEMO_CANDIDATE_ID);
    expect(lenses.map((l) => l.id)).not.toContain(created.body.id);

    // The default lens cannot be archived.
    const def = lenses.find((l) => l.isDefault)!;
    expect((await call(writer, 'archive_career_lens', { profileId: def.id })).body.error.code).toBe(
      'conflict',
    );

    const reader = await connectWith(['candidates:read']);
    for (const [tool, args] of [
      ['create_career_lens', { candidateId: DEMO_CANDIDATE_ID, title: 'x' }],
      ['update_career_lens', { profileId: def.id, revision: def.revision, title: 'x' }],
      ['archive_career_lens', { profileId: def.id }],
    ] as const)
      await expectHidden(reader, tool, args);
    // The service itself refuses a token without the scope.
    expect(await codeOf(svc.candidates.createProfile(reader.actor, DEMO_CANDIDATE_ID, { title: 'x' }))).toBe(
      'forbidden',
    );
    expect(await codeOf(svc.candidates.archiveProfile(reader.actor, def.id))).toBe('forbidden');

    const other = await connectWith(['profile:write'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (await call(other, 'create_career_lens', { candidateId: DEMO_CANDIDATE_ID, title: 'x' })).body.error
        .code,
    ).toBe('not_found');
    expect(
      (await call(other, 'update_career_lens', { profileId: def.id, revision: def.revision, title: 'x' }))
        .body.error.code,
    ).toBe('not_found');
    expect((await call(other, 'archive_career_lens', { profileId: def.id })).body.error.code).toBe(
      'not_found',
    );
  });
});

describe('proof projects', () => {
  let projectId: string;

  it('get_proof_project reads one plan; another candidate cannot', async () => {
    const req = (await svc.jobs.getMatches(owner, appId)).items.find((i) =>
      /Kubernetes/.test(i.requirement.phrase),
    )!;
    const planned = await svc.proofProjects.plan(owner, {
      applicationId: appId,
      requirementId: req.requirement.id,
    });
    projectId = planned.project.id;
    const reader = await connectWith(['candidates:read']);
    const r = await call(reader, 'get_proof_project', { projectId });
    expect(r.isError).toBe(false);
    expect(r.body.id).toBe(projectId);
    expect(r.body.status).toBe('planned');
    const other = await connectWith(['candidates:read'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'get_proof_project', { projectId })).body.error.code).toBe('not_found');
    const none = await connectWith(['jobs:read']);
    await expectHidden(none, 'get_proof_project', { projectId });
  });

  it('refresh_proof_project_repository needs a linked repository, then re-reads it', async () => {
    const writer = await connectWith(['evidence:write']);
    expect((await call(writer, 'refresh_proof_project_repository', { projectId })).body.error.code).toBe(
      'conflict',
    );
    const linked = await call(writer, 'link_proof_project_repository', {
      projectId,
      url: 'https://github.com/octo-demo/kind-api-deploy',
    });
    expect(linked.isError).toBe(false);
    const again = await call(writer, 'refresh_proof_project_repository', { projectId });
    expect(again.isError).toBe(false);
    expect(again.body.status).toBe('repo_linked');
    const reader = await connectWith(['candidates:read']);
    await expectHidden(reader, 'refresh_proof_project_repository', { projectId });
    expect(await codeOf(svc.proofProjects.refreshRepository(reader.actor, projectId))).toBe('forbidden');
    const other = await connectWith(['evidence:write'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'refresh_proof_project_repository', { projectId })).body.error.code).toBe(
      'not_found',
    );
  });

  it('drop_proof_project drops the plan with a write scope only', async () => {
    const reader = await connectWith(['candidates:read']);
    await expectHidden(reader, 'drop_proof_project', { projectId });
    expect(await codeOf(svc.proofProjects.drop(reader.actor, projectId))).toBe('forbidden');
    const other = await connectWith(['profile:write'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'drop_proof_project', { projectId })).body.error.code).toBe('not_found');
    const writer = await connectWith(['profile:write']);
    const r = await call(writer, 'drop_proof_project', { projectId });
    expect(r.isError).toBe(false);
    expect(r.body.dropped).toBe(true);
    expect((await call(reader, 'get_proof_project', { projectId })).body.status).toBe('dropped');
  });
});

describe('profile documents', () => {
  it('get_profile_document reads one document; the candidate scope is enforced', async () => {
    const added = await svc.profileDocuments.add(owner, DEMO_CANDIDATE_ID, {
      origin: 'text',
      text: COURSE,
      title: 'Cloud Native Fundamentals',
    });
    const documentId = added.document.id;
    const reader = await connectWith(['candidates:read']);
    const r = await call(reader, 'get_profile_document', { candidateId: DEMO_CANDIDATE_ID, documentId });
    expect(r.isError).toBe(false);
    expect(r.body.id).toBe(documentId);
    expect(r.body.title).toBe('Cloud Native Fundamentals');
    const other = await connectWith(['candidates:read'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (await call(other, 'get_profile_document', { candidateId: DEMO_CANDIDATE_ID, documentId })).body.error
        .code,
    ).toBe('not_found');
    const none = await connectWith(['jobs:read']);
    await expectHidden(none, 'get_profile_document', { candidateId: DEMO_CANDIDATE_ID, documentId });
  });
});

describe('interview simulation', () => {
  let sessionId: string;

  it('list_interview_sessions and propose_facts_from_interview_session', async () => {
    const s = await svc.interviewSessions.start(owner, appId, { language: 'en', length: 3 });
    sessionId = s.id;
    await svc.interviewSessions.answer(owner, sessionId, { answer: 'I mentored two junior engineers.' });

    const reader = await connectWith(['jobs:read']);
    const list = await call(reader, 'list_interview_sessions', { applicationId: appId });
    expect(list.isError).toBe(false);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(sessionId);
    expect(list.body.provider.ready).toBe(true);
    const otherReader = await connectWith(['jobs:read'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(otherReader, 'list_interview_sessions', { applicationId: appId })).isError).toBe(true);

    const writer = await connectWith(['evidence:write']);
    const before = (
      await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 })
    ).items.length;
    const out = await call(writer, 'propose_facts_from_interview_session', {
      sessionId,
      items: [{ position: 1, index: 0 }],
    });
    expect(out.isError).toBe(false);
    const claimId = out.body.created[0].claimId;
    const proposed = (
      await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, { status: 'proposed', limit: 500 })
    ).items;
    expect(proposed.find((c) => c.id === claimId)?.valueText).toBe('I mentored two junior engineers.');
    expect(
      (await svc.evidence.listClaims(owner, DEMO_CANDIDATE_ID, { status: 'confirmed', limit: 500 })).items,
    ).toHaveLength(before);
    // Idempotent per statement.
    const again = await call(writer, 'propose_facts_from_interview_session', {
      sessionId,
      items: [{ position: 1, index: 0 }],
    });
    expect(again.body.created[0].claimId).toBe(claimId);
    // An unknown statement is refused.
    expect(
      (
        await call(writer, 'propose_facts_from_interview_session', {
          sessionId,
          items: [{ position: 1, index: 9 }],
        })
      ).body.error.code,
    ).toBe('not_found');

    await expectHidden(reader, 'propose_facts_from_interview_session', {
      sessionId,
      items: [{ position: 1, index: 0 }],
    });
    expect(
      await codeOf(
        svc.interviewSessions.proposeFacts(reader.actor, sessionId, { items: [{ position: 1, index: 0 }] }),
      ),
    ).toBe('forbidden');
    const other = await connectWith(['evidence:write'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (
        await call(other, 'propose_facts_from_interview_session', {
          sessionId,
          items: [{ position: 1, index: 0 }],
        })
      ).body.error.code,
    ).toBe('not_found');
  });
});

describe('spoken interview audio and extraction', () => {
  let sessionId: string;

  it('add_interview_audio stores one part and queues transcription', async () => {
    const created = await svc.voice.create(owner, DEMO_CANDIDATE_ID, { language: 'en', consent: true });
    sessionId = created.id;
    const writer = await connectWith(['evidence:write']);
    const r = await call(writer, 'add_interview_audio', {
      sessionId,
      audioBase64: b64(webm(1)),
      mimeType: 'audio/webm',
      origin: 'upload',
      durationMs: 3000,
    });
    expect(r.isError).toBe(false);
    expect(r.body.status).toBe('queued');
    expect(r.body.part).toBe(1);
    expect(r.body.storageKey).toBeUndefined();

    const bad = await call(writer, 'add_interview_audio', {
      sessionId,
      audioBase64: b64(new TextEncoder().encode('<html>no</html> padding')),
      mimeType: 'audio/webm',
    });
    expect(bad.body.error.code).toBe('unsupported_media_type');
    const empty = await call(writer, 'add_interview_audio', {
      sessionId,
      audioBase64: '!!!!!!!!',
      mimeType: 'audio/webm',
    });
    expect(empty.isError).toBe(true);

    const reader = await connectWith(['candidates:read']);
    await expectHidden(reader, 'add_interview_audio', {
      sessionId,
      audioBase64: b64(webm(2)),
      mimeType: 'audio/webm',
    });
    expect(
      await codeOf(svc.voice.addAudio(reader.actor, sessionId, { bytes: webm(2), mimeType: 'audio/webm' })),
    ).toBe('forbidden');
    const other = await connectWith(['evidence:write'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (
        await call(other, 'add_interview_audio', {
          sessionId,
          audioBase64: b64(webm(2)),
          mimeType: 'audio/webm',
        })
      ).body.error.code,
    ).toBe('not_found');
  });

  it('retry_interview_audio re-queues a failed part only', async () => {
    const s = await svc.voice.create(owner, DEMO_CANDIDATE_ID, { language: 'en', consent: true });
    const part = await svc.voice.addAudio(owner, s.id, { bytes: webm(9), mimeType: 'audio/webm' });
    const writer = await connectWith(['evidence:write']);
    const args = { sessionId: s.id, audioId: part.id };
    // Still queued: nothing to retry.
    expect((await call(writer, 'retry_interview_audio', args)).body.error.code).toBe('conflict');
    while (await svc.voice.processOne('test-worker')) {
      // drain the transcription queue: the fake transcriber fails this part
    }
    expect((await svc.voice.get(owner, s.id)).audio[0]?.status).toBe('failed');
    const reader = await connectWith(['candidates:read']);
    await expectHidden(reader, 'retry_interview_audio', args);
    expect(await codeOf(svc.voice.retryAudio(reader.actor, s.id, part.id))).toBe('forbidden');
    const other = await connectWith(['evidence:write'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'retry_interview_audio', args)).body.error.code).toBe('not_found');
    const r = await call(writer, 'retry_interview_audio', args);
    expect(r.isError).toBe(false);
    expect(r.body.status).toBe('queued');
  });

  it('request_spoken_interview_extraction queues extraction of a saved interview (ai:run)', async () => {
    const s = await svc.voice.create(owner, DEMO_CANDIDATE_ID, { language: 'en', consent: true });
    await svc.voice.addTranscript(owner, s.id, {
      text: 'I worked at Fictional Harbour Ltd as a backend engineer.',
    });
    const agent = await connectWith(['ai:run']);
    // Not saved as evidence yet.
    expect(
      (await call(agent, 'request_spoken_interview_extraction', { sessionId: s.id })).body.error.code,
    ).toBe('conflict');
    await svc.voice.finalize(owner, s.id, {});
    // Saving the interview already queued the first extraction.
    expect(
      (await call(agent, 'request_spoken_interview_extraction', { sessionId: s.id })).body.error.code,
    ).toBe('conflict');
    while (await svc.voice.processOne('test-worker')) {
      // run the queued extraction (scripted model, no facts)
    }
    const r = await call(agent, 'request_spoken_interview_extraction', { sessionId: s.id });
    expect(r.body).toEqual({ state: 'queued' });
    expect(
      (await call(agent, 'request_spoken_interview_extraction', { sessionId: s.id })).body.error.code,
    ).toBe('conflict');
    const writer = await connectWith(['evidence:write']);
    await expectHidden(writer, 'request_spoken_interview_extraction', { sessionId: s.id });
    expect(await codeOf(svc.voice.requestExtraction(writer.actor, s.id))).toBe('forbidden');
    const other = await connectWith(['ai:run'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (await call(other, 'request_spoken_interview_extraction', { sessionId: s.id })).body.error.code,
    ).toBe('not_found');
  });
});

describe('design', () => {
  it('compare_design_variants returns facts for 2 to 4 variants (documents:read)', async () => {
    const reader = await connectWith(['documents:read']);
    const r = await call(reader, 'compare_design_variants', {
      documentId: masterId,
      variants: [{ source: { type: 'current' } }, { source: { type: 'template', templateId: 'index' } }],
    });
    expect(r.isError).toBe(false);
    expect(r.body.entries).toHaveLength(2);
    expect(r.body.entries[1].delta.sameContentAsFirst).toBe(true);
    expect(r.body.entries[0].html).toBeUndefined();
    const full = await call(reader, 'compare_design_variants', {
      documentId: masterId,
      includeHtml: true,
      variants: [{ source: { type: 'current' } }, { source: { type: 'template', templateId: 'contour' } }],
    });
    expect(full.body.entries[0].html).toContain('rs-page');
    expect(
      (
        await call(reader, 'compare_design_variants', {
          documentId: masterId,
          variants: [{ source: { type: 'current' } }],
        })
      ).isError,
    ).toBe(true);
    const other = await connectWith(['documents:read'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (
        await call(other, 'compare_design_variants', {
          documentId: masterId,
          variants: [{ source: { type: 'current' } }, { source: { type: 'template', templateId: 'index' } }],
        })
      ).body.error.code,
    ).toBe('not_found');
    const none = await connectWith(['jobs:read']);
    await expectHidden(none, 'compare_design_variants', { documentId: masterId, variants: [] });
  }, 120_000);

  it('reconstruct_design_from_pdf needs consent, stores the file and proposes a style (documents:write)', async () => {
    const exported = await svc.documents.export(owner, masterId, { format: 'pdf', final: false });
    const pdf = (await svc.documents.downloadArtifact(owner, exported.artifact.id)).bytes;
    const doc = await svc.documents.get(owner, masterId);
    const writer = await connectWith(['documents:write']);
    const args = {
      candidateId: DEMO_CANDIDATE_ID,
      filename: 'old-resume.pdf',
      pdfBase64: b64(pdf),
      documentId: masterId,
      baseRevision: doc.draftRevision,
    };
    expect(
      (await call(writer, 'reconstruct_design_from_pdf', { ...args, consent: false })).body.error.code,
    ).toBe('policy_blocked');
    const notPdf = await call(writer, 'reconstruct_design_from_pdf', {
      ...args,
      pdfBase64: b64(new TextEncoder().encode('PK not a pdf')),
      consent: true,
    });
    expect(notPdf.body.error.code).toBe('unsupported_media_type');
    const r = await call(writer, 'reconstruct_design_from_pdf', { ...args, consent: true });
    expect(r.isError).toBe(false);
    expect(r.body.sourceId).toBeTruthy();
    expect(Array.isArray(r.body.report.unsupported)).toBe(true);
    // The document itself is never changed here.
    expect((await svc.documents.get(owner, masterId)).draftHash).toBe(doc.draftHash);

    const reader = await connectWith(['documents:read']);
    await expectHidden(reader, 'reconstruct_design_from_pdf', { ...args, consent: true });
    expect(
      await codeOf(
        svc.design.reconstruct(reader.actor, DEMO_CANDIDATE_ID, {
          filename: 'x.pdf',
          bytes: pdf,
          consent: true,
        }),
      ),
    ).toBe('forbidden');
    const other = await connectWith(['documents:write'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (await call(other, 'reconstruct_design_from_pdf', { ...args, consent: true })).body.error.code,
    ).toBe('not_found');
  }, 120_000);
});

describe('questions and packet names', () => {
  it('confirm_imported_questions stores the confirmed wording (applications:write)', async () => {
    const writer = await connectWith(['applications:write']);
    const r = await call(writer, 'confirm_imported_questions', {
      applicationId: appId,
      text: '1. Why do you want to work with us?\n2. Describe your Kubernetes experience.',
    });
    expect(r.isError).toBe(false);
    expect(r.body.created).toBe(2);
    expect((await svc.copilot.questions.list(owner, appId)).map((q) => q.originalText)).toContain(
      'Why do you want to work with us?',
    );
    const reader = await connectWith(['jobs:read']);
    await expectHidden(reader, 'confirm_imported_questions', { applicationId: appId, text: 'x?' });
    expect(await codeOf(svc.questionImport.confirm(reader.actor, { applicationId: appId, text: 'x?' }))).toBe(
      'forbidden',
    );
    const other = await connectWith(['applications:write'], [DEMO_CANDIDATE_B_ID]);
    expect(
      (await call(other, 'confirm_imported_questions', { applicationId: appId, text: 'x?' })).isError,
    ).toBe(true);
  });

  it('preview_packet_file_names lists file names without building anything (jobs:read)', async () => {
    const reader = await connectWith(['jobs:read']);
    const r = await call(reader, 'preview_packet_file_names', { applicationId: appId, combinedPdf: true });
    expect(r.isError).toBe(false);
    expect(r.body.files.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).toMatch(/Resume/);
    expect((await svc.copilot.packet.list(owner, appId)).length).toBe(0);
    const other = await connectWith(['jobs:read'], [DEMO_CANDIDATE_B_ID]);
    expect((await call(other, 'preview_packet_file_names', { applicationId: appId })).isError).toBe(true);
    const none = await connectWith(['candidates:read']);
    await expectHidden(none, 'preview_packet_file_names', { applicationId: appId });
  });
});
