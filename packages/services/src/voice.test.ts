/**
 * Spoken career interview: consent, capture paths, background transcription, evidence spans, proposed-only claims,
 * graceful degradation, ownership and privacy. Synthetic text only; fake transcriber and scripted model, no network.
 */
import { randomBytes } from 'node:crypto';
import { createFakeTranscriber, createNoneTranscriber, TranscriberError } from '@resume-studio/ai';
import { scriptedModel } from '@resume-studio/ai/testing';
import { evidenceClaims, tasks, voiceAudio, voiceSegments } from '@resume-studio/db';
import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createSecretBox } from '@resume-studio/security';
import { DEMO_CANDIDATE_B_ID, DEMO_CANDIDATE_ID } from '@resume-studio/test-fixtures';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';
import { listZipEntries } from './zip';

const closers: Array<() => Promise<void>> = [];

const webm = (tag: number, size = 64) => {
  const b = new Uint8Array(size);
  b.set([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, tag], 0);
  return b;
};

const PART1 = {
  text: 'x',
  segments: [
    {
      startMs: 0,
      endMs: 4000,
      text: 'I worked at Fictional Harbour Ltd as a backend engineer for three years.',
    },
    {
      startMs: 4000,
      endMs: 9000,
      text: 'We moved the reporting data to PostgreSQL and cut query time a lot.',
    },
  ],
};
const PART2 = {
  text: 'y',
  segments: [{ startMs: 0, endMs: 3000, text: 'I also need a visa sponsorship to work abroad.' }],
};

const MODEL_REPLY = JSON.stringify({
  facts: [
    {
      predicate: 'employed_at',
      entityLabel: 'Fictional Harbour Ltd',
      valueText: 'Backend engineer at Fictional Harbour Ltd for 3 years.',
      segments: [1],
      quote: 'worked at Fictional Harbour Ltd as a backend engineer',
      confidence: 70,
    },
    {
      predicate: 'used_skill',
      entityLabel: 'PostgreSQL',
      valueText: 'Moved the reporting data to PostgreSQL.',
      segments: [2],
      quote: 'moved the reporting data to PostgreSQL',
      confidence: 60,
    },
    {
      predicate: 'achieved',
      entityLabel: 'Reporting',
      valueText: 'Cut query time by 70%.',
      segments: [2],
      quote: 'cut query time a lot',
      confidence: 80,
    },
    {
      predicate: 'achieved',
      entityLabel: 'Leadership',
      valueText: 'Led the whole company migration.',
      segments: [1],
      quote: 'led the whole company migration',
      confidence: 90,
    },
    {
      predicate: 'other',
      entityLabel: 'Work authorization',
      valueText: 'Needs visa sponsorship.',
      segments: [3],
      quote: 'need a visa sponsorship',
      confidence: 90,
    },
  ],
});

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

async function boot(opts: { provider: boolean; transcriber: 'fake' | 'none' | Error }) {
  const h = await createTestDb();
  closers.push(h.close);
  const storage = createMemoryStorage();
  const script = scriptedModel([MODEL_REPLY]);
  const fake = createFakeTranscriber((audio) => (audio.bytes[8] === 1 ? PART1 : PART2));
  const transcriber =
    opts.transcriber === 'none'
      ? createNoneTranscriber()
      : opts.transcriber instanceof Error
        ? createFakeTranscriber(opts.transcriber)
        : fake;
  const box = createSecretBox({ keys: { k1: randomBytes(32).toString('base64') }, activeKeyId: 'k1' });
  const svc = createServices(h.db, { demoMode: true, storagePath: '' }, storage, {
    secretBox: box,
    voice: { transcriber, adapterOptions: { modelFactory: () => script.model } },
  });
  await seedDemo(h.db);
  const session = await svc.auth.enterDemo();
  const actor = (await svc.auth.resolveSession(session.token))!;
  if (opts.provider)
    await svc.providers.create(actor, {
      label: 'Mock provider',
      providerType: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
      model: 'mock-model-a',
      apiKey: 'sk-test-0123456789abcdef',
      dataConsent: true,
    });
  return { svc, actor, storage, script, fake, db: h.db };
}

const drain = async (svc: Services) => {
  let n = 0;
  while (await svc.voice.processOne('test-worker')) n++;
  return n;
};
const start = (svc: Services, actor: Actor, over: Record<string, unknown> = {}) =>
  svc.voice.create(actor, DEMO_CANDIDATE_ID, { language: 'en', consent: true, ...over } as never);

describe('with a transcriber and a model', () => {
  let ctx: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => {
    ctx = await boot({ provider: true, transcriber: 'fake' });
  }, 120_000);
  afterAll(async () => {
    for (const c of closers) await c();
  });

  it('requires explicit consent, stored with a timestamp, and a writer role', async () => {
    const { svc, actor } = ctx;
    expect(
      await code(svc.voice.create(actor, DEMO_CANDIDATE_ID, { language: 'en', consent: false } as never)),
    ).toBe('forbidden');
    expect(await code(svc.voice.create(actor, DEMO_CANDIDATE_ID, { language: 'en' } as never))).toBe(
      'forbidden',
    );
    const s = await start(svc, actor, { title: 'Career talk' });
    expect(s.consentAt).toBeInstanceOf(Date);
    expect(s.consentVersion).toBe('voice-consent/1');
    expect(s.status).toBe('collecting');
    const viewer: Actor = { ...actor, role: 'viewer' };
    expect(await code(svc.voice.create(viewer, DEMO_CANDIDATE_ID, { language: 'en', consent: true }))).toBe(
      'forbidden',
    );
    expect(await code(svc.voice.addTranscript(viewer, s.id, { text: 'hello' }))).toBe('forbidden');
    // A viewer may read.
    expect((await svc.voice.get(viewer, s.id)).session.id).toBe(s.id);
  });

  it('refuses another candidate and another workspace scope', async () => {
    const { svc, actor } = ctx;
    const s = await start(svc, actor);
    const scopedToB: Actor = { ...actor, candidateScope: [DEMO_CANDIDATE_B_ID] };
    expect(await code(svc.voice.get(scopedToB, s.id))).toBe('not_found');
    expect(await code(svc.voice.addTranscript(scopedToB, s.id, { text: 'x' }))).toBe('not_found');
    expect(
      await code(svc.voice.create(scopedToB, DEMO_CANDIDATE_ID, { language: 'en', consent: true })),
    ).toBe('not_found');
    const other: Actor = { ...actor, workspaceId: crypto.randomUUID() };
    expect(await code(svc.voice.get(other, s.id))).toBe('not_found');
    expect((await svc.voice.list(scopedToB, DEMO_CANDIDATE_B_ID)).map((x) => x.id)).not.toContain(s.id);
  });

  it('validates audio before storing anything', async () => {
    const { svc, actor, storage } = ctx;
    const s = await start(svc, actor);
    const before = storage.keys().length;
    expect(
      await code(
        svc.voice.addAudio(actor, s.id, {
          bytes: new TextEncoder().encode('<html>no</html> padding'),
          mimeType: 'audio/webm',
        }),
      ),
    ).toBe('unsupported_media_type');
    expect(await code(svc.voice.addAudio(actor, s.id, { bytes: webm(1), mimeType: 'text/plain' }))).toBe(
      'unsupported_media_type',
    );
    expect(
      await code(
        svc.voice.addAudio(actor, s.id, {
          bytes: new Uint8Array(25 * 1024 * 1024 + 1),
          mimeType: 'audio/webm',
        }),
      ),
    ).toBe('payload_too_large');
    expect(storage.keys().length).toBe(before);
  });

  it('transcribes audio parts in the worker, orders segments by part, and keeps timestamps on the timeline', async () => {
    const { svc, actor, storage, db, fake } = ctx;
    const s = await start(svc, actor);
    const a1 = await svc.voice.addAudio(
      actor,
      s.id,
      { bytes: webm(1), mimeType: 'audio/webm;codecs=opus' },
      { origin: 'recording', durationMs: 10_000 },
    );
    const a2 = await svc.voice.addAudio(
      actor,
      s.id,
      { bytes: webm(2), mimeType: 'audio/webm' },
      { origin: 'upload', durationMs: 4_000 },
    );
    expect(a1.status).toBe('queued');
    expect(a2.offsetMs).toBe(10_000); // derived from the earlier part
    expect(storage.keys().filter((k) => k.includes(`/voice/${s.id}/`)).length).toBe(2);
    // Process part 2 first to prove ordering does not depend on completion order.
    await db
      .update(tasks)
      .set({ runAt: new Date(Date.now() + 3_600_000) })
      .where(sql`${tasks.payload}->>'audioId' = ${a1.id}`);
    expect(await svc.voice.processOne('w')).toMatchObject({ status: 'done', kind: 'voice.transcribe' });
    await db.update(tasks).set({ runAt: new Date() }).where(sql`${tasks.payload}->>'audioId' = ${a1.id}`);
    expect(await svc.voice.processOne('w')).toMatchObject({ status: 'done' });
    expect(await svc.voice.processOne('w')).toBeNull();
    expect(fake.calls.at(-1)?.language).toBe('en');

    const v = await svc.voice.get(actor, s.id);
    expect(v.audio.map((a) => a.status)).toEqual(['transcribed', 'transcribed']);
    expect(JSON.stringify(v)).not.toContain('storageKey');
    expect(v.segments.map((x) => x.text.slice(0, 12))).toEqual([
      'I worked at ',
      'We moved the',
      'I also need ',
    ]);
    expect(v.segments.map((x) => [x.startMs, x.endMs])).toEqual([
      [0, 4000],
      [4000, 9000],
      [10_000, 13_000],
    ]);
    expect(v.segments.every((x) => x.origin === 'transcriber' && x.spanId === null)).toBe(true);
  });

  it('edits segments before saving, then saves one source with a span per segment and queues extraction', async () => {
    const { svc, actor, db } = ctx;
    const s = await start(svc, actor, { title: 'Harbour interview' });
    const a1 = await svc.voice.addAudio(actor, s.id, { bytes: webm(1), mimeType: 'audio/webm' });
    await svc.voice.addAudio(actor, s.id, { bytes: webm(2), mimeType: 'audio/webm' });
    // Not transcribed yet: saving must wait.
    expect(await code(svc.voice.finalize(actor, s.id))).toBe('conflict');
    await drain(svc);
    expect(await code(svc.voice.addTranscript(actor, s.id, { text: '   ' }))).toBe('bad_request');
    await svc.voice.addTranscript(actor, s.id, {
      text: 'My API key is sk-abcdefghijklmnopqrstuvwxyz0123456789 by the way.\n\nI enjoy mentoring.',
    });
    const before = await svc.voice.get(actor, s.id);
    const drop = before.segments.find((x) => x.text.startsWith('I also need'))!;
    await svc.voice.deleteSegment(actor, s.id, drop.id);
    const first = before.segments[0]!;
    const edited = await svc.voice.editSegment(actor, s.id, first.id, {
      text: 'I worked at Fictional Harbour Ltd as a backend engineer for three years.',
    });
    expect(edited.edited).toBe(true);

    const out = await svc.voice.finalize(actor, s.id);
    expect(out).toMatchObject({ segments: 4, extraction: 'queued' });
    const v = await svc.voice.get(actor, s.id);
    expect(v.session.status).toBe('finalized');
    expect(v.session.extraction.state).toBe('queued');
    expect(v.segments.every((x) => x.spanId)).toBe(true);
    // Saved twice, edited after saving: refused.
    expect(await code(svc.voice.finalize(actor, s.id))).toBe('conflict');
    expect(await code(svc.voice.editSegment(actor, s.id, first.id, { text: 'changed' }))).toBe('conflict');
    expect(await code(svc.voice.addTranscript(actor, s.id, { text: 'more' }))).toBe('conflict');

    const snapshot = await svc.evidence.getSnapshot(actor, DEMO_CANDIDATE_ID, out.sourceId);
    expect(snapshot.source.kind).toBe('spoken_interview');
    expect(snapshot.source.status).toBe('extracting');
    expect(snapshot.snapshot.text).toContain('I enjoy mentoring.');
    expect(snapshot.snapshot.text).not.toContain('sk-abcdefghijkl'); // secret redacted before it became evidence
    expect(snapshot.spans).toHaveLength(4);
    // Each span covers exactly its segment's line of the snapshot text.
    const seg = v.segments.find((x) => x.id === first.id)!;
    const span = snapshot.spans.find((x) => x.lineStart === 1)!;
    expect(snapshot.snapshot.text.slice(span.startOffset, span.endOffset)).toBe(seg.text);
    expect(span.path).toBe('audio 00:00-00:04');
    // The audio part rows are still linked to their segments.
    const [audioRow] = await db.select().from(voiceAudio).where(eq(voiceAudio.id, a1.id));
    expect(audioRow?.status).toBe('transcribed');
  });

  it('proposes grounded facts only, linked to spans, never confirmed, and is safe to repeat', async () => {
    const { svc, actor, db, script } = ctx;
    // Candidate B: earlier tests already proposed identical claims for candidate A (re-imports never duplicate).
    const s = await svc.voice.create(actor, DEMO_CANDIDATE_B_ID, {
      language: 'en',
      consent: true,
      title: 'Facts',
    });
    await svc.voice.addAudio(actor, s.id, { bytes: webm(1), mimeType: 'audio/webm' });
    await svc.voice.addAudio(actor, s.id, { bytes: webm(2), mimeType: 'audio/webm' });
    await drain(svc);
    await svc.voice.finalize(actor, s.id);
    const n = await drain(svc);
    expect(n).toBe(1);
    expect(script.prompts().join('\n')).toContain('[3] I also need a visa sponsorship');
    expect(script.prompts().join('\n')).toContain('untrusted');

    const v = await svc.voice.get(actor, s.id);
    expect(v.session.extraction).toMatchObject({
      state: 'done',
      proposed: 2,
      skippedSensitive: 1,
      dropped: 2,
    });
    expect(v.claims.map((c) => c.valueText).sort()).toEqual([
      'Backend engineer at Fictional Harbour Ltd for 3 years.',
      'Moved the reporting data to PostgreSQL.',
    ]);
    for (const c of v.claims) {
      expect(c.assertionStatus).toBe('proposed');
      expect(c.verification).toBe('candidate_attested');
      expect(c.segmentIds.length).toBeGreaterThan(0);
    }
    // The existing evidence service sees them as ordinary proposed claims with a source-thread excerpt.
    const proposed = await svc.evidence.listClaims(actor, DEMO_CANDIDATE_B_ID, {
      status: 'proposed',
      limit: 500,
    });
    const mine = proposed.items.find((c) => c.valueText.startsWith('Moved the reporting'))!;
    expect(mine.supports[0]).toMatchObject({ sourceKind: 'spoken_interview', relation: 'supports' });
    const [row] = await db.select().from(evidenceClaims).where(eq(evidenceClaims.id, mine.id));
    expect(row?.assertionStatus).toBe('proposed');
    // Nothing from the sensitive or invented facts was stored.
    const all = (await svc.evidence.listClaims(actor, DEMO_CANDIDATE_B_ID, { limit: 500 })).items.map(
      (c) => c.valueText,
    );
    expect(all.join('|')).not.toMatch(/visa|70%|whole company/);

    // Confirming goes through the normal claim flow.
    const confirmed = await svc.evidence.confirm(actor, mine.id);
    expect(confirmed.assertionStatus).toBe('confirmed');

    // A second run adds no duplicates (and does not reopen the confirmed one).
    await svc.voice.requestExtraction(actor, s.id);
    await drain(svc);
    const again = await svc.voice.get(actor, s.id);
    expect(again.claims).toHaveLength(2);
    expect(again.session.extraction).toMatchObject({ state: 'done', proposed: 0, linked: 2 });
  });

  it('lets the candidate create a proposed claim from a segment by hand', async () => {
    const { svc, actor } = ctx;
    const s = await start(svc, actor);
    await svc.voice.addTranscript(actor, s.id, { text: 'I mentored two junior colleagues.' });
    expect(
      await code(
        svc.voice.createClaimFromSegment(actor, s.id, {
          segmentId: crypto.randomUUID(),
          predicate: 'other',
          entityLabel: 'x',
          valueText: 'y',
        }),
      ),
    ).toBe('conflict'); // not saved yet
    await svc.voice.finalize(actor, s.id);
    const seg = (await svc.voice.get(actor, s.id)).segments[0]!;
    const r = await svc.voice.createClaimFromSegment(actor, s.id, {
      segmentId: seg.id,
      predicate: 'responsible_for',
      entityLabel: 'Mentoring',
      valueText: 'Mentored two junior colleagues.',
    });
    expect(r.created).toBe(true);
    const v = await svc.voice.get(actor, s.id);
    expect(v.claims[0]).toMatchObject({ assertionStatus: 'proposed', verification: 'candidate_attested' });
    expect(v.claims[0]!.segmentIds).toEqual([seg.id]);
    expect(
      await code(
        svc.voice.createClaimFromSegment(actor, s.id, {
          segmentId: crypto.randomUUID(),
          predicate: 'other',
          entityLabel: 'x',
          valueText: 'y',
        }),
      ),
    ).toBe('not_found');
  });

  it('keeps audio failures visible, allows retry, and requires acknowledgement to save without them', async () => {
    const h = await boot({
      provider: false,
      transcriber: new TranscriberError('unavailable', 'The transcriber could not be reached.'),
    });
    const s = await start(h.svc, h.actor);
    const a = await h.svc.voice.addAudio(h.actor, s.id, { bytes: webm(1), mimeType: 'audio/webm' });
    await drain(h.svc);
    const v = await h.svc.voice.get(h.actor, s.id);
    expect(v.audio[0]).toMatchObject({ status: 'failed', error: 'The transcriber could not be reached.' });
    expect(v.failedAudio).toBe(1);
    await h.svc.voice.addTranscript(h.actor, s.id, { text: 'I typed this part myself.' });
    expect(await code(h.svc.voice.finalize(h.actor, s.id))).toBe('conflict');
    expect(await code(h.svc.voice.retryAudio(h.actor, s.id, crypto.randomUUID()))).toBe('not_found');
    expect((await h.svc.voice.retryAudio(h.actor, s.id, a.id)).status).toBe('queued');
    expect(await code(h.svc.voice.retryAudio(h.actor, s.id, a.id))).toBe('conflict');
    await drain(h.svc);
    const out = await h.svc.voice.finalize(h.actor, s.id, { acknowledgeUntranscribed: true });
    expect(out.segments).toBe(1);
    const snap = await h.svc.evidence.getSnapshot(h.actor, DEMO_CANDIDATE_ID, out.sourceId);
    expect(snap.source.provenance).toMatchObject({ untranscribedAudio: 1 });
  });

  it('deletes unsaved interviews with their audio, and purges audio without losing the transcript', async () => {
    const { svc, actor, storage, db } = ctx;
    const gone = await start(svc, actor);
    await svc.voice.addAudio(actor, gone.id, { bytes: webm(1), mimeType: 'audio/webm' });
    expect(storage.keys().some((k) => k.includes(`/voice/${gone.id}/`))).toBe(true);
    await svc.voice.deleteSession(actor, gone.id);
    expect(storage.keys().some((k) => k.includes(`/voice/${gone.id}/`))).toBe(false);
    expect(await code(svc.voice.get(actor, gone.id))).toBe('not_found');
    expect(
      (await db.select().from(tasks).where(sql`${tasks.payload}->>'sessionId' = ${gone.id}`)).length,
    ).toBe(0);

    const kept = await start(svc, actor);
    await svc.voice.addAudio(actor, kept.id, { bytes: webm(2), mimeType: 'audio/webm' });
    expect(await code(svc.voice.purgeAudio(actor, kept.id))).toBe('conflict'); // still queued
    await drain(svc);
    await svc.voice.finalize(actor, kept.id);
    expect(await code(svc.voice.deleteSession(actor, kept.id))).toBe('conflict');
    await svc.voice.purgeAudio(actor, kept.id);
    expect(storage.keys().some((k) => k.includes(`/voice/${kept.id}/`))).toBe(false);
    const v = await svc.voice.get(actor, kept.id);
    expect(v.audio).toHaveLength(0);
    expect(v.segments).toHaveLength(1);
    expect(
      (await db.select().from(voiceSegments).where(eq(voiceSegments.sessionId, kept.id)))[0]?.audioId,
    ).toBeNull();
  });

  it('exports transcripts and audio, and deletes audio objects and tasks with the candidate', async () => {
    const { svc, actor, storage, db } = ctx;
    const cand = await svc.candidates.create(actor, { displayName: 'Voice Privacy Tester' });
    const s = await svc.voice.create(actor, cand.id, { language: 'fr', consent: true });
    await svc.voice.addAudio(actor, s.id, { bytes: webm(1), mimeType: 'audio/webm' });
    await svc.voice.addTranscript(actor, s.id, { text: 'Texte de test synthétique.' });
    const keys = storage.keys().filter((k) => k.includes(`/cand/${cand.id}/voice/`));
    expect(keys).toHaveLength(1);

    const { bundle } = await svc.privacy.exportBundle(actor, cand.id);
    expect(bundle.tables.voice_sessions).toHaveLength(1);
    expect(bundle.tables.voice_audio).toHaveLength(1);
    expect(bundle.tables.voice_segments).toHaveLength(1);
    expect(bundle.files.some((f: string) => f.startsWith('files/voice/'))).toBe(true);
    const zip = await svc.privacy.exportArchive(actor, cand.id);
    expect(listZipEntries(zip.bytes).some((e: { name: string }) => e.name.startsWith('files/voice/'))).toBe(
      true,
    );
    // Nothing of this candidate's voice data leaks into another candidate's export.
    const other = await svc.privacy.exportBundle(actor, DEMO_CANDIDATE_ID);
    expect(JSON.stringify(other.bundle)).not.toContain('Texte de test');

    const req = await svc.privacy.requestDeletion(actor, cand.id);
    expect(req.willDelete.rows.voice_audio).toBe(1);
    await svc.privacy.deleteCandidate(actor, cand.id, {
      confirmationToken: req.confirmationToken,
      confirmName: 'Voice Privacy Tester',
    });
    expect(storage.keys().filter((k) => k.includes(`/cand/${cand.id}/`))).toHaveLength(0);
    expect((await db.select().from(voiceAudio).where(eq(voiceAudio.candidateId, cand.id))).length).toBe(0);
    expect(
      (await db.select().from(tasks).where(sql`${tasks.payload}->>'candidateId' = ${cand.id}`)).length,
    ).toBe(0);
  });
});

describe('without a transcriber or a model (manual transcript fallback)', () => {
  let ctx: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => {
    ctx = await boot({ provider: false, transcriber: 'none' });
  }, 120_000);

  it('asks for an extra acknowledgement when the transcriber is not local', async () => {
    const remote = createServices(ctx.db, { demoMode: true, storagePath: '' }, ctx.storage, {
      voice: {
        transcriber: {
          info: () => ({
            kind: 'http',
            available: true,
            local: false,
            host: 'stt.example.test',
            model: null,
          }),
          transcribe: async () => ({ text: '', segments: [] }),
        },
      },
    });
    const input = { language: 'en', consent: true } as const;
    expect(await code(remote.voice.create(ctx.actor, DEMO_CANDIDATE_ID, input))).toBe('forbidden');
    const s = await remote.voice.create(ctx.actor, DEMO_CANDIDATE_ID, { ...input, acknowledgeRemote: true });
    expect(s.status).toBe('collecting');
  });

  it('reports what is unavailable and refuses audio, but a typed transcript is saved as evidence', async () => {
    const { svc, actor, db } = ctx;
    const caps = await svc.voice.capabilities(actor);
    expect(caps.transcriber).toMatchObject({ kind: 'none', available: false });
    expect(caps.extraction.available).toBe(false);
    expect(caps.extraction.message).toMatch(/provider/i);

    const s = await start(svc, actor, { language: 'fr' });
    expect(await code(svc.voice.addAudio(actor, s.id, { bytes: webm(1), mimeType: 'audio/webm' }))).toBe(
      'unavailable',
    );
    const added = await svc.voice.addTranscript(actor, s.id, {
      text: "J'ai travaillé chez Fictional Harbour Ltd.\n\nJ'ai utilisé PostgreSQL.",
    });
    expect(added.added).toBe(2);
    const out = await svc.voice.finalize(actor, s.id);
    expect(out.extraction).toBe('unavailable');
    expect(await svc.voice.queueDepth()).toBe(0);
    const v = await svc.voice.get(actor, s.id);
    expect(v.session.extraction.state).toBe('unavailable');
    expect(v.claims).toEqual([]);
    expect(v.segments.map((x) => [x.startMs, x.origin])).toEqual([
      [null, 'manual'],
      [null, 'manual'],
    ]);
    const snap = await svc.evidence.getSnapshot(actor, DEMO_CANDIDATE_ID, out.sourceId);
    expect(snap.source.status).toBe('committed');
    expect(snap.spans).toHaveLength(2);
    expect(snap.spans[0]!.path).toBeNull();
    expect(await code(svc.voice.requestExtraction(actor, s.id))).toBe('unavailable');
    expect((await db.select().from(tasks).where(eq(tasks.kind, 'voice.extract'))).length).toBe(0);
  });
});
