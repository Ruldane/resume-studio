/**
 * Spoken career interview (SPEC §6.4 candidate interview, §18.1 privacy). The candidate talks about their career;
 * the app turns it into source evidence and PROPOSED claims that the candidate then confirms in the evidence vault.
 *
 *  - Consent comes first and is stored with its timestamp on the session; nothing is recorded or kept before it.
 *  - Capture is a browser recording (parts), an uploaded audio file, or a typed/pasted transcript. The transcript
 *    path needs no transcriber and no model, so the feature always works.
 *  - Transcription runs in the worker through the durable task queue (`voice.transcribe`); the transcriber is a
 *    pluggable adapter (local open-source Whisper server by default).
 *  - Finalizing creates ONE source whose spans are the transcript segments (timestamps kept), after secrets are
 *    redacted. Fact extraction is a second background task (`voice.extract`): the model proposes, the host keeps
 *    only facts whose quote and numbers appear in the cited segments, skips sensitive personal topics and stores the
 *    rest as `proposed` / `candidate_attested` claims. Nothing is ever auto-confirmed. Without a usable model the
 *    transcript and its spans are still saved and the candidate can create claims from segments by hand.
 *  - Audio and transcripts are candidate-owned, scoped through `loadCandidate`, exported and deleted with it.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  type AdapterOptions,
  ProviderError,
  SPOKEN_FACTS_CONTRACT,
  SpokenFactsOutput,
  type Transcriber,
  TranscriberError,
  type TranscriberInfo,
} from '@resume-studio/ai';
import {
  claimSupports,
  type Db,
  type DbOrTx,
  evidenceClaims,
  sourceSnapshots,
  sourceSpans,
  sources,
  tasks,
  voiceAudio,
  voiceSegments,
  voiceSessions,
} from '@resume-studio/db';
import {
  ClaimPredicate,
  DomainError,
  isModelTaskPending,
  modelTaskPending,
  SYSTEM_POLICY,
  untrustedBlock,
} from '@resume-studio/domain';
import { scanForSecrets } from '@resume-studio/security';
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { MAX_SNAPSHOT_CHARS, slugKey } from './evidence-extract';
import type { ProviderService } from './providers';
import { createTaskQueue, LeaseLostError, type TaskRow } from './run-queue';
import { type ObjectStorage, storageKeys } from './storage';
import {
  batchSegments,
  cleanSegmentText,
  entityKeyFor,
  formatClock,
  gateFacts,
  type KeptFact,
  MAX_AUDIO_PARTS,
  MAX_SEGMENT_CHARS,
  MAX_SEGMENTS_PER_SESSION,
  MAX_SESSION_AUDIO_BYTES,
  numberedTranscript,
  type SegmentForExtraction,
  splitLong,
  splitTranscript,
  VOICE_CONSENT_VERSION,
  validateAudio,
} from './voice-extract';

export { MAX_AUDIO_BYTES } from './voice-extract';

const sha256 = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

export const TRANSCRIBE_TASK = 'voice.transcribe';
export const EXTRACT_TASK = 'voice.extract';
export const SPOKEN_PARSER_VERSION = 'spoken/1';
const EXTRACTOR_NAME = 'spoken-interview-ai';
const MAX_EXTRACT_BATCHES = 3;

// ───────────────────────────── contracts ─────────────────────────────

export const VoiceCreateInput = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  language: z.enum(['en', 'fr']),
  /** The explicit consent to record, transcribe and keep this interview. Must be `true`. */
  consent: z.boolean(),
  /** Required when the transcriber is not on this machine/network. */
  acknowledgeRemote: z.boolean().optional(),
});

export const VoiceTranscriptInput = z.object({ text: z.string().min(1).max(400_000) });
export const VoiceSegmentPatch = z.object({
  text: z
    .string()
    .min(1)
    .max(MAX_SEGMENT_CHARS * 2),
});
export const VoiceFinalizeInput = z.object({ acknowledgeUntranscribed: z.boolean().optional() });
export const VoiceAudioMeta = z.object({
  origin: z.enum(['recording', 'upload']).default('upload'),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(6 * 3_600_000)
    .optional(),
  offsetMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3_600_000)
    .optional(),
});
export const VoiceClaimInput = z.object({
  segmentId: z.uuid(),
  predicate: ClaimPredicate,
  entityLabel: z.string().trim().min(1).max(200),
  valueText: z.string().trim().min(1).max(2000),
});

export type VoiceSessionRow = typeof voiceSessions.$inferSelect;
export type VoiceAudioRow = typeof voiceAudio.$inferSelect;
export type VoiceSegmentRow = typeof voiceSegments.$inferSelect;

export type ExtractionState =
  | 'none'
  | 'queued'
  | 'running'
  /** Waiting for an external agent (Claude Code, Codex) to fulfil the extraction model tasks over MCP. */
  | 'awaiting_agent'
  | 'done'
  | 'unavailable'
  | 'failed';
export interface ExtractionInfo {
  state: ExtractionState;
  message?: string;
  proposed?: number;
  linked?: number;
  skippedSensitive?: number;
  dropped?: number;
  truncated?: boolean;
  model?: string;
  at?: string;
}

export interface VoiceClaimView {
  id: string;
  predicate: string;
  entityLabel: string;
  valueText: string;
  assertionStatus: string;
  verification: string;
  revision: number;
  segmentIds: string[];
}

export type VoiceAudioView = Omit<VoiceAudioRow, 'storageKey' | 'sha256' | 'workspaceId'>;

export interface VoiceSessionView {
  session: Omit<VoiceSessionRow, 'extraction'> & { extraction: ExtractionInfo };
  audio: VoiceAudioView[];
  segments: Array<Omit<VoiceSegmentRow, 'workspaceId'>>;
  claims: VoiceClaimView[];
  /** Raw counts of audio parts still waiting for the worker. */
  pendingAudio: number;
  failedAudio: number;
}

export interface VoiceCapabilities {
  transcriber: TranscriberInfo;
  extraction: { available: boolean; message: string | null };
  consentVersion: string;
  limits: { maxAudioBytes: number; maxAudioParts: number; maxSegmentChars: number };
}

export interface VoiceDeps {
  db: Db;
  storage: ObjectStorage;
  transcriber: Transcriber;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
  now?: () => Date;
  leaseMs?: number;
}

export interface VoiceProcessOutcome {
  status: 'done' | 'failed' | 'skipped' | 'lease_lost';
  kind: string;
}

const parse = <S extends z.ZodType>(schema: S, input: unknown): z.output<S> => {
  const r = schema.safeParse(input);
  if (!r.success)
    throw new DomainError(
      'validation_failed',
      'Some fields are not valid.',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  return r.data;
};

const spanPath = (startMs: number | null, endMs: number | null) =>
  startMs === null ? null : `audio ${formatClock(startMs)}-${formatClock(endMs ?? startMs)}`;

const TaskPayload = z.object({ sessionId: z.uuid(), candidateId: z.uuid(), audioId: z.uuid().optional() });

export function createVoiceService(deps: VoiceDeps) {
  const { db, storage, transcriber } = deps;
  const now = deps.now ?? (() => new Date());
  const leaseMs = deps.leaseMs ?? 120_000;
  const queue = createTaskQueue(db, now);
  const prefix = (workspaceId: string, candidateId: string) =>
    `${storageKeys.candidatePrefix(workspaceId, candidateId)}voice/`;

  // ───────────── loading (every path goes through loadCandidate) ─────────────

  async function loadSession(actor: Actor, sessionId: string, tx: DbOrTx = db): Promise<VoiceSessionRow> {
    if (!z.uuid().safeParse(sessionId).success) throw new DomainError('not_found', 'Interview not found.');
    const [row] = await tx
      .select()
      .from(voiceSessions)
      .where(and(eq(voiceSessions.id, sessionId), eq(voiceSessions.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Interview not found.');
    await loadCandidate(tx, actor, row.candidateId); // not_found when out of scope
    return row;
  }

  function assertConsent(s: VoiceSessionRow) {
    if (!s.consentAt || !s.consentVersion)
      throw new DomainError(
        'forbidden',
        'Consent to record and transcribe this interview is required first.',
      );
  }
  function assertCollecting(s: VoiceSessionRow) {
    if (s.status !== 'collecting')
      throw new DomainError(
        'conflict',
        'This interview is already saved as evidence. Start a new one to add more.',
      );
  }

  const extractionOf = (s: VoiceSessionRow): ExtractionInfo => {
    const e = (s.extraction ?? {}) as Partial<ExtractionInfo>;
    return { state: 'none', ...e } as ExtractionInfo;
  };

  async function lockSession(tx: DbOrTx, sessionId: string) {
    await tx
      .select({ id: voiceSessions.id })
      .from(voiceSessions)
      .where(eq(voiceSessions.id, sessionId))
      .for('update');
  }

  async function nextPart(tx: DbOrTx, sessionId: string): Promise<number> {
    const [a] = await tx
      .select({ m: max(voiceAudio.part) })
      .from(voiceAudio)
      .where(eq(voiceAudio.sessionId, sessionId));
    const [b] = await tx
      .select({ m: max(voiceSegments.part) })
      .from(voiceSegments)
      .where(eq(voiceSegments.sessionId, sessionId));
    return Math.max(a?.m ?? 0, b?.m ?? 0) + 1;
  }

  async function extractionReadiness(
    workspaceId: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      const p = await deps.providers.resolveForTask(workspaceId, 'extraction');
      if (!p.enabled) return { ok: false, message: 'The default AI provider is disabled.' };
      if (!p.dataConsent)
        return {
          ok: false,
          message:
            'Data sharing is not enabled for the AI provider. Turn it on in Settings to extract facts with a model.',
        };
      return { ok: true };
    } catch {
      return { ok: false, message: 'No AI provider is configured, so no facts were proposed automatically.' };
    }
  }

  async function setExtraction(tx: DbOrTx, sessionId: string, info: ExtractionInfo) {
    await tx
      .update(voiceSessions)
      .set({ extraction: { ...info, at: now().toISOString() }, updatedAt: now() })
      .where(eq(voiceSessions.id, sessionId));
  }

  async function setSourceStatus(tx: DbOrTx, sourceId: string | null, status: string) {
    if (!sourceId) return;
    await tx.update(sources).set({ status, updatedAt: now() }).where(eq(sources.id, sourceId));
  }

  // ───────────── claims ─────────────

  /** Same de-duplication as imports: an identical claim only gains a support; a rejected one is not reopened. */
  async function storeFacts(
    tx: DbOrTx,
    ws: string,
    candidateId: string,
    facts: Array<
      Pick<KeptFact, 'predicate' | 'entityLabel' | 'entityKey' | 'valueText' | 'spanIds' | 'quote'> & {
        confidence: number | null;
      }
    >,
    extractor: { name: string; version: string },
  ) {
    const existing = await tx
      .select({
        id: evidenceClaims.id,
        entityKey: evidenceClaims.entityKey,
        predicate: evidenceClaims.predicate,
        valueText: evidenceClaims.valueText,
        status: evidenceClaims.assertionStatus,
      })
      .from(evidenceClaims)
      .where(eq(evidenceClaims.candidateId, candidateId));
    const keyOf = (c: { entityKey: string; predicate: string; valueText: string }) =>
      `${c.entityKey}|${c.predicate}|${collapse(c.valueText).toLowerCase()}`;
    const byKey = new Map(existing.map((e) => [keyOf(e), e]));
    const claimRows: Array<typeof evidenceClaims.$inferInsert> = [];
    const supportRows: Array<typeof claimSupports.$inferInsert> = [];
    const touched: string[] = [];
    let linked = 0;
    let skippedRejected = 0;
    for (const f of facts) {
      const supportsFor = (claimId: string) =>
        f.spanIds.slice(0, 3).map((spanId) => ({
          workspaceId: ws,
          candidateId,
          claimId,
          spanId,
          relation: 'supports',
          excerpt: f.quote.slice(0, 500),
          extractor: extractor.name,
          extractorVersion: extractor.version,
        }));
      const k = keyOf(f);
      const prior = byKey.get(k);
      if (prior) {
        if (prior.status === 'rejected') skippedRejected++;
        else {
          const have = await tx
            .select({ spanId: claimSupports.spanId })
            .from(claimSupports)
            .where(eq(claimSupports.claimId, prior.id));
          const haveSet = new Set(have.map((h) => h.spanId));
          const add = supportsFor(prior.id).filter((s) => !haveSet.has(s.spanId));
          supportRows.push(...add);
          touched.push(prior.id);
          linked++;
        }
        continue;
      }
      const id = randomUUID();
      byKey.set(k, {
        id,
        entityKey: f.entityKey,
        predicate: f.predicate,
        valueText: f.valueText,
        status: 'proposed',
      });
      claimRows.push({
        id,
        workspaceId: ws,
        candidateId,
        entityKey: f.entityKey,
        entityLabel: f.entityLabel,
        predicate: f.predicate,
        value: { text: f.valueText, spokenQuote: f.quote },
        valueText: collapse(f.valueText),
        assertionStatus: 'proposed',
        // The candidate said it; a transcript is not independent verification.
        verification: 'candidate_attested',
        precision: null,
        confidenceHint: f.confidence,
      });
      supportRows.push(...supportsFor(id));
      touched.push(id);
    }
    if (claimRows.length) await tx.insert(evidenceClaims).values(claimRows);
    if (supportRows.length) await tx.insert(claimSupports).values(supportRows);
    return { created: claimRows.length, linked, skippedRejected, claimIds: touched };
  }

  // ───────────── worker: transcription ─────────────

  async function failAudio(task: TaskRow, workerId: string, audioId: string, message: string) {
    await db.transaction(async (tx) => {
      await queue.assertLease(tx, task.id, workerId);
      await tx
        .update(voiceAudio)
        .set({ status: 'failed', error: message.slice(0, 300), updatedAt: now() })
        .where(eq(voiceAudio.id, audioId));
      await queue.failTask(tx, task.id, message);
    });
  }

  async function processTranscribe(
    task: TaskRow,
    workerId: string,
    signal: AbortSignal,
  ): Promise<VoiceProcessOutcome> {
    const payload = TaskPayload.safeParse(task.payload);
    const kind = TRANSCRIBE_TASK;
    if (!payload.success || !payload.data.audioId) {
      await db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.failTask(tx, task.id, 'Invalid task payload.');
      });
      return { status: 'failed', kind };
    }
    const { audioId, sessionId, candidateId } = payload.data;
    const [audio] = await db
      .select()
      .from(voiceAudio)
      .where(
        and(
          eq(voiceAudio.id, audioId),
          eq(voiceAudio.sessionId, sessionId),
          eq(voiceAudio.candidateId, candidateId),
        ),
      );
    const [session] = audio
      ? await db.select().from(voiceSessions).where(eq(voiceSessions.id, sessionId))
      : [undefined];
    if (!audio || !session) {
      // The interview or this audio part was deleted while the task waited.
      await db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.complete(tx, task.id, { skipped: 'gone' });
      });
      return { status: 'skipped', kind };
    }
    await db
      .update(voiceAudio)
      .set({ status: 'transcribing', attempts: audio.attempts + 1, updatedAt: now() })
      .where(eq(voiceAudio.id, audioId));
    let bytes: Uint8Array;
    try {
      bytes = await storage.get(audio.storageKey);
    } catch {
      await failAudio(task, workerId, audioId, 'The stored audio could not be read.');
      return { status: 'failed', kind };
    }
    let result: Awaited<ReturnType<Transcriber['transcribe']>>;
    try {
      result = await transcriber.transcribe(
        {
          bytes,
          mimeType: audio.mimeType,
          filename: `part-${audio.part}.${audio.mimeType.split('/')[1] ?? 'bin'}`,
        },
        { language: session.language, signal },
      );
    } catch (e) {
      if (signal.aborted) throw new LeaseLostError();
      const message =
        e instanceof TranscriberError
          ? e.message
          : 'Transcription failed unexpectedly. Try again or paste the text.';
      await failAudio(task, workerId, audioId, message);
      return { status: 'failed', kind };
    }
    const pieces: Array<{ startMs: number; endMs: number; text: string }> = [];
    for (const s of result.segments) {
      const texts = splitLong(collapse(s.text));
      texts.forEach((text, i) => {
        // A long segment is cut at sentence ends; the pieces share its time window proportionally.
        const span = Math.max(0, s.endMs - s.startMs);
        const from = s.startMs + Math.floor((span * i) / texts.length);
        const to = i === texts.length - 1 ? s.endMs : s.startMs + Math.floor((span * (i + 1)) / texts.length);
        pieces.push({ startMs: from, endMs: to, text });
      });
    }
    await db.transaction(async (tx) => {
      await queue.assertLease(tx, task.id, workerId);
      await lockSession(tx, sessionId);
      const [current] = await tx.select().from(voiceAudio).where(eq(voiceAudio.id, audioId));
      if (!current) {
        await queue.complete(tx, task.id, { skipped: 'gone' });
        return;
      }
      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(voiceSegments)
        .where(
          and(
            eq(voiceSegments.sessionId, sessionId),
            sql`${voiceSegments.audioId} is distinct from ${audioId}`,
          ),
        );
      const room = Math.max(0, MAX_SEGMENTS_PER_SESSION - n);
      await tx.delete(voiceSegments).where(eq(voiceSegments.audioId, audioId));
      const rows = pieces.slice(0, room).map((p, idx) => ({
        workspaceId: session.workspaceId,
        candidateId,
        sessionId,
        audioId,
        part: audio.part,
        idx,
        startMs: audio.offsetMs + p.startMs,
        endMs: audio.offsetMs + p.endMs,
        text: p.text,
        origin: 'transcriber' as const,
      }));
      if (rows.length) await tx.insert(voiceSegments).values(rows);
      await tx
        .update(voiceAudio)
        .set({ status: 'transcribed', error: null, updatedAt: now() })
        .where(eq(voiceAudio.id, audioId));
      await queue.complete(tx, task.id, { segments: rows.length });
    });
    return { status: 'done', kind };
  }

  // ───────────── worker: fact extraction ─────────────

  async function loadSegmentsForExtraction(sessionId: string): Promise<SegmentForExtraction[]> {
    const rows = await db
      .select()
      .from(voiceSegments)
      .where(eq(voiceSegments.sessionId, sessionId))
      .orderBy(asc(voiceSegments.part), asc(voiceSegments.idx));
    return rows
      .filter((r) => r.spanId)
      .map((r, i) => ({ n: i + 1, id: r.id, spanId: r.spanId as string, text: r.text }));
  }

  async function performExtraction(session: VoiceSessionRow, signal?: AbortSignal) {
    const ws = session.workspaceId;
    const ready = await extractionReadiness(ws);
    if (!ready.ok) {
      await setExtraction(db, session.id, { state: 'unavailable', message: ready.message });
      await setSourceStatus(db, session.sourceId, 'committed');
      return;
    }
    const segments = await loadSegmentsForExtraction(session.id);
    if (segments.length === 0) {
      await setExtraction(db, session.id, {
        state: 'done',
        message: 'The transcript has no text to read.',
        proposed: 0,
      });
      await setSourceStatus(db, session.sourceId, 'committed');
      return;
    }
    await setExtraction(db, session.id, { state: 'running' });
    // One replayable operation: with an external agent each batch waits for its output, then the same gates apply.
    try {
      return await deps.providers.taskStore.runOperation(
        {
          actor: workerActorFor(session),
          candidateId: session.candidateId,
          key: `voice.extract:${session.id}`,
          feature: 'voice.extract',
          origin: { kind: 'operation', name: 'voice.extract', args: { sessionId: session.id } },
        },
        () => extractAndStore(session, segments, signal),
      );
    } catch (e) {
      if (!isModelTaskPending(e)) throw e;
      await setExtraction(db, session.id, {
        state: 'awaiting_agent',
        message:
          'Waiting for your external agent: ask Claude Code or Codex to run the pending Resume Studio tasks.',
      });
      return;
    }
  }

  async function extractAndStore(
    session: VoiceSessionRow,
    segments: SegmentForExtraction[],
    signal?: AbortSignal,
  ) {
    const ws = session.workspaceId;
    const batches = batchSegments(segments);
    const used = batches.slice(0, MAX_EXTRACT_BATCHES);
    const truncated = batches.length > used.length;
    const kept: KeptFact[] = [];
    let skippedSensitive = 0;
    let dropped = 0;
    let model = '';
    try {
      const target = await deps.providers.resolveForTask(ws, 'extraction');
      const adapter = deps.providers.modelAdapterFor(target, {
        workspaceId: ws,
        source: 'spoken_interview',
        adapterOptions: deps.adapterOptions,
      });
      model = adapter.model;
      for (const batch of used) {
        const system = [
          SYSTEM_POLICY,
          `Operation: ${SPOKEN_FACTS_CONTRACT.title} (${SPOKEN_FACTS_CONTRACT.operation} v${SPOKEN_FACTS_CONTRACT.version})\n${SPOKEN_FACTS_CONTRACT.instructions}`,
        ].join('\n\n');
        const prompt = [
          `Task: extract career facts from this spoken interview. The speaker used ${session.language === 'fr' ? 'French' : 'English'}.`,
          untrustedBlock('spoken interview transcript', numberedTranscript(batch)),
        ].join('\n\n');
        const r = await adapter.generateStructured(
          {
            system,
            prompt,
            task: {
              contract: `${SPOKEN_FACTS_CONTRACT.operation}@${SPOKEN_FACTS_CONTRACT.version}`,
              purpose: SPOKEN_FACTS_CONTRACT.title,
            },
          },
          SpokenFactsOutput,
          signal,
        );
        const gated = gateFacts(r.value, batch);
        kept.push(...gated.kept);
        skippedSensitive += gated.skippedSensitive;
        dropped += gated.dropped.length;
      }
    } catch (e) {
      if (isModelTaskPending(e)) throw e;
      if (signal?.aborted) throw new LeaseLostError();
      const message =
        e instanceof ProviderError || e instanceof DomainError
          ? e.message
          : 'The model could not be used for extraction.';
      await setExtraction(db, session.id, { state: 'failed', message });
      await setSourceStatus(db, session.sourceId, 'committed');
      return;
    }
    const actor = workerActorFor(session);
    const result = await db.transaction(async (tx) => {
      const stored = await storeFacts(
        tx,
        ws,
        session.candidateId,
        kept.map((k) => ({ ...k, confidence: k.confidence })),
        { name: EXTRACTOR_NAME, version: SPOKEN_FACTS_CONTRACT.version },
      );
      const open = stored.created + stored.linked;
      await setSourceStatus(tx, session.sourceId, open > 0 ? 'review' : 'committed');
      await setExtraction(tx, session.id, {
        state: 'done',
        proposed: stored.created,
        linked: stored.linked,
        skippedSensitive,
        dropped,
        truncated,
        model,
        ...(truncated && {
          message: 'Only the first part of a long interview was read; run extraction on shorter interviews.',
        }),
      });
      await audit(tx, actor, 'voice.extract', { type: 'voice_session', id: session.id }, 'ok', {
        proposed: stored.created,
        linked: stored.linked,
        skippedSensitive,
        dropped,
      });
      return stored;
    });
    return result;
  }

  const workerActorFor = (s: Pick<VoiceSessionRow, 'workspaceId' | 'candidateId'>): Actor => ({
    kind: 'system',
    id: 'worker',
    workspaceId: s.workspaceId,
    role: 'owner',
    candidateScope: [s.candidateId],
    scopes: ['*'],
  });

  async function processExtract(
    task: TaskRow,
    workerId: string,
    signal: AbortSignal,
  ): Promise<VoiceProcessOutcome> {
    const kind = EXTRACT_TASK;
    const payload = TaskPayload.safeParse(task.payload);
    const [session] = payload.success
      ? await db.select().from(voiceSessions).where(eq(voiceSessions.id, payload.data.sessionId))
      : [undefined];
    if (session?.status !== 'finalized') {
      await db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.complete(tx, task.id, { skipped: 'gone' });
      });
      return { status: 'skipped', kind };
    }
    await performExtraction(session, signal);
    await db.transaction(async (tx) => {
      await queue.assertLease(tx, task.id, workerId);
      await queue.complete(tx, task.id);
    });
    return { status: 'done', kind };
  }

  // ───────────── service ─────────────

  return {
    transcriberInfo: (): TranscriberInfo => transcriber.info(),

    async capabilities(actor: Actor): Promise<VoiceCapabilities> {
      const ready = await extractionReadiness(actor.workspaceId);
      return {
        transcriber: transcriber.info(),
        extraction: { available: ready.ok, message: ready.ok ? null : ready.message },
        consentVersion: VOICE_CONSENT_VERSION,
        limits: {
          maxAudioBytes: 25 * 1024 * 1024,
          maxAudioParts: MAX_AUDIO_PARTS,
          maxSegmentChars: MAX_SEGMENT_CHARS,
        },
      };
    },

    async create(actor: Actor, candidateId: string, input: z.input<typeof VoiceCreateInput>) {
      requireWriteOrScope(actor, 'evidence:write');
      await loadCandidate(db, actor, candidateId);
      if ((input as { consent?: unknown } | null)?.consent !== true)
        throw new DomainError(
          'forbidden',
          'Consent is required before anything is recorded or transcribed. Read and accept the consent statement first.',
        );
      const data = parse(VoiceCreateInput, input);
      const info = transcriber.info();
      if (info.kind !== 'none' && info.available && !info.local && !data.acknowledgeRemote)
        throw new DomainError(
          'forbidden',
          'The transcriber is not on this machine or network. Confirm that audio may be sent to it first.',
        );
      const [row] = await db
        .insert(voiceSessions)
        .values({
          workspaceId: actor.workspaceId,
          candidateId,
          title: data.title ?? 'Spoken interview',
          language: data.language,
          consentAt: now(),
          consentVersion: VOICE_CONSENT_VERSION,
          extraction: { state: 'none' },
        })
        .returning();
      await audit(db, actor, 'voice.create', { type: 'voice_session', id: row!.id }, 'ok', {
        language: data.language,
        consentVersion: VOICE_CONSENT_VERSION,
        transcriber: info.kind,
      });
      return row!;
    },

    async list(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const rows = await db
        .select()
        .from(voiceSessions)
        .where(
          and(eq(voiceSessions.candidateId, candidateId), eq(voiceSessions.workspaceId, actor.workspaceId)),
        )
        .orderBy(sql`${voiceSessions.createdAt} desc`);
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      const [segCounts, audioCounts] = await Promise.all([
        db
          .select({ id: voiceSegments.sessionId, n: sql<number>`count(*)::int` })
          .from(voiceSegments)
          .where(inArray(voiceSegments.sessionId, ids))
          .groupBy(voiceSegments.sessionId),
        db
          .select({ id: voiceAudio.sessionId, n: sql<number>`count(*)::int` })
          .from(voiceAudio)
          .where(inArray(voiceAudio.sessionId, ids))
          .groupBy(voiceAudio.sessionId),
      ]);
      return rows.map((r) => ({
        ...r,
        extraction: extractionOf(r),
        segmentCount: segCounts.find((c) => c.id === r.id)?.n ?? 0,
        audioCount: audioCounts.find((c) => c.id === r.id)?.n ?? 0,
      }));
    },

    async get(actor: Actor, sessionId: string): Promise<VoiceSessionView> {
      const s = await loadSession(actor, sessionId);
      const [audio, segments] = await Promise.all([
        db.select().from(voiceAudio).where(eq(voiceAudio.sessionId, s.id)).orderBy(asc(voiceAudio.part)),
        db
          .select()
          .from(voiceSegments)
          .where(eq(voiceSegments.sessionId, s.id))
          .orderBy(asc(voiceSegments.part), asc(voiceSegments.idx)),
      ]);
      const links = await db
        .select({ claimId: claimSupports.claimId, segmentId: voiceSegments.id })
        .from(claimSupports)
        .innerJoin(voiceSegments, eq(claimSupports.spanId, voiceSegments.spanId))
        .where(and(eq(voiceSegments.sessionId, s.id), eq(claimSupports.candidateId, s.candidateId)));
      const claimIds = [...new Set(links.map((l) => l.claimId))];
      const claimRows = claimIds.length
        ? await db
            .select({
              id: evidenceClaims.id,
              predicate: evidenceClaims.predicate,
              entityLabel: evidenceClaims.entityLabel,
              valueText: evidenceClaims.valueText,
              assertionStatus: evidenceClaims.assertionStatus,
              verification: evidenceClaims.verification,
              revision: evidenceClaims.revision,
            })
            .from(evidenceClaims)
            .where(and(inArray(evidenceClaims.id, claimIds), eq(evidenceClaims.candidateId, s.candidateId)))
            .orderBy(asc(evidenceClaims.createdAt))
        : [];
      const claims: VoiceClaimView[] = claimRows.map((c) => ({
        ...c,
        segmentIds: links.filter((l) => l.claimId === c.id).map((l) => l.segmentId),
      }));
      return {
        session: { ...s, extraction: extractionOf(s) },
        audio: audio.map(({ storageKey: _k, sha256: _h, workspaceId: _w, ...a }) => a),
        segments: segments.map(({ workspaceId: _w, ...seg }) => seg),
        claims,
        pendingAudio: audio.filter((a) => a.status === 'queued' || a.status === 'transcribing').length,
        failedAudio: audio.filter((a) => a.status === 'failed').length,
      };
    },

    /** One audio part (a browser recording segment or an uploaded file). Needs a configured transcriber. */
    async addAudio(
      actor: Actor,
      sessionId: string,
      file: { bytes: Uint8Array; mimeType: string },
      meta: z.input<typeof VoiceAudioMeta> = {},
    ) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertConsent(s);
      assertCollecting(s);
      const m = parse(VoiceAudioMeta, meta);
      if (!transcriber.info().available)
        throw new DomainError(
          'unavailable',
          'No transcriber is configured on this server. Paste or type the transcript instead.',
        );
      const { mime, ext } = validateAudio(file.bytes, file.mimeType);
      const audioId = randomUUID();
      const key = `${prefix(s.workspaceId, s.candidateId)}${s.id}/${audioId}.${ext}`;
      await storage.put(key, file.bytes);
      try {
        return await db.transaction(async (tx) => {
          await lockSession(tx, s.id);
          const existing = await tx.select().from(voiceAudio).where(eq(voiceAudio.sessionId, s.id));
          if (existing.length >= MAX_AUDIO_PARTS)
            throw new DomainError(
              'payload_too_large',
              `An interview can have at most ${MAX_AUDIO_PARTS} audio parts.`,
            );
          const total = existing.reduce((a, r) => a + r.sizeBytes, 0) + file.bytes.byteLength;
          if (total > MAX_SESSION_AUDIO_BYTES)
            throw new DomainError('payload_too_large', 'This interview has reached its audio size limit.');
          const part = await nextPart(tx, s.id);
          const offsetMs =
            m.offsetMs ?? existing.reduce((end, r) => Math.max(end, r.offsetMs + (r.durationMs ?? 0)), 0);
          const [row] = await tx
            .insert(voiceAudio)
            .values({
              id: audioId,
              workspaceId: s.workspaceId,
              candidateId: s.candidateId,
              sessionId: s.id,
              part,
              storageKey: key,
              mimeType: mime,
              sizeBytes: file.bytes.byteLength,
              sha256: sha256(file.bytes),
              origin: m.origin,
              offsetMs,
              durationMs: m.durationMs ?? null,
              status: 'queued',
            })
            .returning();
          await queue.enqueue(tx, {
            workspaceId: s.workspaceId,
            kind: TRANSCRIBE_TASK,
            payload: { audioId, sessionId: s.id, candidateId: s.candidateId },
            idempotencyKey: `${TRANSCRIBE_TASK}:${audioId}:0`,
            maxAttempts: 2,
          });
          await audit(tx, actor, 'voice.audio_add', { type: 'voice_session', id: s.id }, 'ok', {
            part,
            bytes: file.bytes.byteLength,
            origin: m.origin,
          });
          const { storageKey: _k, sha256: _h, workspaceId: _w, ...view } = row!;
          return view;
        });
      } catch (e) {
        await storage.delete(key).catch(() => undefined);
        throw e;
      }
    },

    async retryAudio(actor: Actor, sessionId: string, audioId: string) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertConsent(s);
      assertCollecting(s);
      if (!transcriber.info().available)
        throw new DomainError('unavailable', 'No transcriber is configured on this server.');
      if (!z.uuid().safeParse(audioId).success) throw new DomainError('not_found', 'Audio part not found.');
      return db.transaction(async (tx) => {
        const [a] = await tx
          .select()
          .from(voiceAudio)
          .where(and(eq(voiceAudio.id, audioId), eq(voiceAudio.sessionId, s.id)))
          .for('update');
        if (!a) throw new DomainError('not_found', 'Audio part not found.');
        if (a.status !== 'failed')
          throw new DomainError('conflict', 'Only a failed audio part can be retried.');
        await tx
          .update(voiceAudio)
          .set({ status: 'queued', error: null, updatedAt: now() })
          .where(eq(voiceAudio.id, a.id));
        await queue.enqueue(tx, {
          workspaceId: s.workspaceId,
          kind: TRANSCRIBE_TASK,
          payload: { audioId: a.id, sessionId: s.id, candidateId: s.candidateId },
          idempotencyKey: `${TRANSCRIBE_TASK}:${a.id}:${a.attempts}`,
          maxAttempts: 2,
        });
        await audit(tx, actor, 'voice.audio_retry', { type: 'voice_session', id: s.id });
        return { id: a.id, status: 'queued' as const };
      });
    },

    /** Typed or pasted transcript: the always-available path (no transcriber, no model). */
    async addTranscript(actor: Actor, sessionId: string, input: z.input<typeof VoiceTranscriptInput>) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertConsent(s);
      assertCollecting(s);
      const data = parse(VoiceTranscriptInput, input);
      const pieces = splitTranscript(data.text).filter((p) => cleanSegmentText(p));
      if (pieces.length === 0) throw new DomainError('bad_request', 'The transcript is empty.');
      return db.transaction(async (tx) => {
        await lockSession(tx, s.id);
        const [{ n } = { n: 0 }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(voiceSegments)
          .where(eq(voiceSegments.sessionId, s.id));
        if (n + pieces.length > MAX_SEGMENTS_PER_SESSION)
          throw new DomainError(
            'payload_too_large',
            'This transcript is too long. Split it into separate interviews.',
          );
        const part = await nextPart(tx, s.id);
        const rows = await tx
          .insert(voiceSegments)
          .values(
            pieces.map((text, idx) => ({
              workspaceId: s.workspaceId,
              candidateId: s.candidateId,
              sessionId: s.id,
              part,
              idx,
              startMs: null,
              endMs: null,
              text,
              origin: 'manual' as const,
            })),
          )
          .returning({ id: voiceSegments.id });
        await audit(tx, actor, 'voice.transcript_add', { type: 'voice_session', id: s.id }, 'ok', {
          segments: rows.length,
        });
        return { added: rows.length, part };
      });
    },

    async editSegment(
      actor: Actor,
      sessionId: string,
      segmentId: string,
      input: z.input<typeof VoiceSegmentPatch>,
    ) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertCollecting(s);
      const data = parse(VoiceSegmentPatch, input);
      const text = collapse(data.text);
      if (!text) throw new DomainError('validation_failed', 'The segment cannot be empty.');
      if (!z.uuid().safeParse(segmentId).success) throw new DomainError('not_found', 'Segment not found.');
      const [row] = await db
        .update(voiceSegments)
        .set({ text, edited: true, updatedAt: now() })
        .where(and(eq(voiceSegments.id, segmentId), eq(voiceSegments.sessionId, s.id)))
        .returning({ id: voiceSegments.id, text: voiceSegments.text, edited: voiceSegments.edited });
      if (!row) throw new DomainError('not_found', 'Segment not found.');
      return row;
    },

    async deleteSegment(actor: Actor, sessionId: string, segmentId: string) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertCollecting(s);
      if (!z.uuid().safeParse(segmentId).success) throw new DomainError('not_found', 'Segment not found.');
      const rows = await db
        .delete(voiceSegments)
        .where(and(eq(voiceSegments.id, segmentId), eq(voiceSegments.sessionId, s.id)))
        .returning({ id: voiceSegments.id });
      if (rows.length === 0) throw new DomainError('not_found', 'Segment not found.');
      return { ok: true as const };
    },

    /** Discards an interview that was never saved as evidence (audio objects included). */
    async deleteSession(actor: Actor, sessionId: string) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertCollecting(s);
      const audio = await db
        .select({ k: voiceAudio.storageKey })
        .from(voiceAudio)
        .where(eq(voiceAudio.sessionId, s.id));
      await db.transaction(async (tx) => {
        await tx
          .delete(tasks)
          .where(
            and(
              eq(tasks.workspaceId, s.workspaceId),
              inArray(tasks.kind, [TRANSCRIBE_TASK, EXTRACT_TASK]),
              sql`${tasks.payload}->>'sessionId' = ${s.id}`,
            ),
          );
        await tx.delete(voiceSegments).where(eq(voiceSegments.sessionId, s.id));
        await tx.delete(voiceAudio).where(eq(voiceAudio.sessionId, s.id));
        await tx.delete(voiceSessions).where(eq(voiceSessions.id, s.id));
        await audit(tx, actor, 'voice.delete', { type: 'voice_session', id: s.id });
      });
      for (const a of audio) await storage.delete(a.k).catch(() => undefined);
      return { ok: true as const };
    },

    /** Deletes the audio objects of an interview but keeps the transcript, the source and the claims. */
    async purgeAudio(actor: Actor, sessionId: string) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      const audio = await db.select().from(voiceAudio).where(eq(voiceAudio.sessionId, s.id));
      if (audio.some((a) => a.status === 'queued' || a.status === 'transcribing'))
        throw new DomainError('conflict', 'Wait until transcription has finished before deleting the audio.');
      await db.transaction(async (tx) => {
        await tx
          .delete(tasks)
          .where(
            and(
              eq(tasks.workspaceId, s.workspaceId),
              eq(tasks.kind, TRANSCRIBE_TASK),
              sql`${tasks.payload}->>'sessionId' = ${s.id}`,
            ),
          );
        await tx.update(voiceSegments).set({ audioId: null }).where(eq(voiceSegments.sessionId, s.id));
        await tx.delete(voiceAudio).where(eq(voiceAudio.sessionId, s.id));
        await audit(tx, actor, 'voice.purge_audio', { type: 'voice_session', id: s.id }, 'ok', {
          parts: audio.length,
        });
      });
      for (const a of audio) await storage.delete(a.storageKey).catch(() => undefined);
      return { purged: audio.length };
    },

    /**
     * Saves the transcript as ONE source: every non-empty segment becomes a span (offsets into the snapshot text,
     * timestamps in the span path). Secrets are redacted first. Extraction is then queued when a model is usable.
     */
    async finalize(actor: Actor, sessionId: string, input: z.input<typeof VoiceFinalizeInput> = {}) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      assertConsent(s);
      assertCollecting(s);
      const data = parse(VoiceFinalizeInput, input);
      const audio = await db.select().from(voiceAudio).where(eq(voiceAudio.sessionId, s.id));
      if (audio.some((a) => a.status === 'queued' || a.status === 'transcribing'))
        throw new DomainError(
          'conflict',
          'Transcription is still running. Wait for it to finish, then save.',
        );
      const failed = audio.filter((a) => a.status === 'failed');
      if (failed.length > 0 && !data.acknowledgeUntranscribed)
        throw new DomainError(
          'conflict',
          `${failed.length} audio part${failed.length === 1 ? ' was' : 's were'} not transcribed and will be missing. Retry them, or save without them.`,
          { failedAudio: failed.length },
        );
      const segRows = await db
        .select()
        .from(voiceSegments)
        .where(eq(voiceSegments.sessionId, s.id))
        .orderBy(asc(voiceSegments.part), asc(voiceSegments.idx));
      const cleaned = segRows
        .map((r) => ({ row: r, text: cleanSegmentText(r.text) }))
        .filter((c) => c.text.length > 0);
      if (cleaned.length === 0)
        throw new DomainError('bad_request', 'The transcript is empty. Add some text first.');
      const text = cleaned.map((c) => c.text).join('\n');
      if (text.length > MAX_SNAPSHOT_CHARS)
        throw new DomainError('payload_too_large', 'This transcript is too long to save as one source.');
      const secretFindings = cleaned.reduce((a, c) => a + scanForSecrets(c.row.text).length, 0);
      const ready = await extractionReadiness(s.workspaceId);

      const sourceId = randomUUID();
      const raw = new TextEncoder().encode(`${s.id}\n${text}`);
      const rawHash = sha256(raw);
      const storageKey = storageKeys.source(
        s.workspaceId,
        s.candidateId,
        `${sourceId}/${rawHash.slice(0, 16)}`,
      );
      await storage.put(storageKey, new TextEncoder().encode(text));
      try {
        return await db.transaction(async (tx) => {
          await lockSession(tx, s.id);
          const [fresh] = await tx.select().from(voiceSessions).where(eq(voiceSessions.id, s.id));
          if (fresh?.status !== 'collecting')
            throw new DomainError('conflict', 'This interview was already saved.');
          const info = transcriber.info();
          const [source] = await tx
            .insert(sources)
            .values({
              id: sourceId,
              workspaceId: s.workspaceId,
              candidateId: s.candidateId,
              kind: 'spoken_interview',
              title: s.title,
              sha256: rawHash,
              storageKey,
              mimeType: 'text/plain',
              sizeBytes: raw.byteLength,
              status: ready.ok ? 'extracting' : 'committed',
              parserVersion: SPOKEN_PARSER_VERSION,
              provenance: {
                importer: 'spoken_interview',
                sessionId: s.id,
                language: s.language,
                consentAt: s.consentAt.toISOString(),
                consentVersion: s.consentVersion,
                segments: cleaned.length,
                audioParts: audio.length,
                untranscribedAudio: failed.length,
                transcriber:
                  info.kind === 'none' ? 'manual' : { kind: info.kind, model: info.model, local: info.local },
                secretFindings,
              },
            })
            .returning();
          const [snap] = await tx
            .insert(sourceSnapshots)
            .values({
              workspaceId: s.workspaceId,
              candidateId: s.candidateId,
              sourceId,
              textHash: sha256(text),
              normalizedText: text,
              meta: { chars: text.length, segments: cleaned.length, language: s.language, secretFindings },
            })
            .returning();
          let offset = 0;
          const spanRows = cleaned.map((c, i) => {
            const start = offset;
            offset += c.text.length + 1;
            return {
              id: randomUUID(),
              workspaceId: s.workspaceId,
              candidateId: s.candidateId,
              snapshotId: snap!.id,
              startOffset: start,
              endOffset: start + c.text.length,
              path: spanPath(c.row.startMs, c.row.endMs),
              lineStart: i + 1,
              lineEnd: i + 1,
              textHash: sha256(c.text),
              excerpt: c.text.slice(0, 500),
            };
          });
          for (let i = 0; i < spanRows.length; i += 200)
            await tx.insert(sourceSpans).values(spanRows.slice(i, i + 200));
          for (let i = 0; i < cleaned.length; i++) {
            await tx
              .update(voiceSegments)
              .set({ spanId: spanRows[i]!.id, text: cleaned[i]!.text, updatedAt: now() })
              .where(eq(voiceSegments.id, cleaned[i]!.row.id));
          }
          // Empty segments have no span and stay out of the evidence.
          const emptyIds = segRows.filter((r) => !cleaned.some((c) => c.row.id === r.id)).map((r) => r.id);
          if (emptyIds.length) await tx.delete(voiceSegments).where(inArray(voiceSegments.id, emptyIds));
          await tx
            .update(voiceSessions)
            .set({
              status: 'finalized',
              sourceId,
              finalizedAt: now(),
              updatedAt: now(),
              extraction: ready.ok
                ? { state: 'queued', at: now().toISOString() }
                : { state: 'unavailable', message: ready.message, at: now().toISOString() },
            })
            .where(eq(voiceSessions.id, s.id));
          if (ready.ok)
            await queue.enqueue(tx, {
              workspaceId: s.workspaceId,
              kind: EXTRACT_TASK,
              payload: { sessionId: s.id, candidateId: s.candidateId },
              idempotencyKey: `${EXTRACT_TASK}:${s.id}:0`,
              maxAttempts: 2,
            });
          await audit(tx, actor, 'voice.finalize', { type: 'voice_session', id: s.id }, 'ok', {
            sourceId,
            segments: cleaned.length,
            secretFindings,
          });
          return {
            sourceId,
            segments: cleaned.length,
            extraction: ready.ok ? ('queued' as const) : ('unavailable' as const),
            source: source!,
          };
        });
      } catch (e) {
        await storage.delete(storageKey).catch(() => undefined);
        throw e;
      }
    },

    /** Queues fact extraction again (for example after configuring a provider). Safe to repeat: no duplicates. */
    async requestExtraction(actor: Actor, sessionId: string) {
      requireWrite(actor);
      const s = await loadSession(actor, sessionId);
      if (s.status !== 'finalized')
        throw new DomainError('conflict', 'Save the interview as evidence first.');
      const cur = extractionOf(s);
      if (cur.state === 'queued' || cur.state === 'running')
        throw new DomainError('conflict', 'Fact extraction is already in progress.');
      if (cur.state === 'awaiting_agent')
        throw new DomainError(
          'conflict',
          'Fact extraction is waiting for your external agent. Ask Claude Code or Codex to run the pending Resume Studio tasks, or cancel the task in Settings > AI routing.',
        );
      const ready = await extractionReadiness(s.workspaceId);
      if (!ready.ok) {
        await setExtraction(db, s.id, { state: 'unavailable', message: ready.message });
        throw new DomainError('unavailable', ready.message);
      }
      const runNo = Date.now();
      await db.transaction(async (tx) => {
        await setExtraction(tx, s.id, { state: 'queued' });
        await setSourceStatus(tx, s.sourceId, 'extracting');
        await queue.enqueue(tx, {
          workspaceId: s.workspaceId,
          kind: EXTRACT_TASK,
          payload: { sessionId: s.id, candidateId: s.candidateId },
          idempotencyKey: `${EXTRACT_TASK}:${s.id}:${runNo}`,
          maxAttempts: 2,
        });
        await audit(tx, actor, 'voice.extract_request', { type: 'voice_session', id: s.id });
      });
      return { state: 'queued' as const };
    },

    /**
     * Runs fact extraction now (MCP `extract_spoken_interview_facts`) instead of queueing it for the worker. With an
     * external agent it stops at the first model task and reports it as pending.
     */
    async extractNow(actor: Actor, sessionId: string) {
      requireWrite(actor);
      const s = await loadSession(actor, sessionId);
      if (s.status !== 'finalized')
        throw new DomainError('conflict', 'Save the interview as evidence first.');
      const cur = extractionOf(s);
      if (cur.state === 'queued' || cur.state === 'running')
        throw new DomainError('conflict', 'Fact extraction is already in progress.');
      const ready = await extractionReadiness(s.workspaceId);
      if (!ready.ok) {
        await setExtraction(db, s.id, { state: 'unavailable', message: ready.message });
        throw new DomainError('unavailable', ready.message);
      }
      await setSourceStatus(db, s.sourceId, 'extracting');
      const stored = await performExtraction(s);
      const [fresh] = await db.select().from(voiceSessions).where(eq(voiceSessions.id, s.id));
      const extraction = extractionOf(fresh!);
      if (extraction.state === 'awaiting_agent') {
        const ids = await deps.providers.taskStore.openTaskIds(s.workspaceId, `voice.extract:${s.id}`);
        throw modelTaskPending(ids);
      }
      return { sessionId: s.id, extraction, ...(stored && { claimIds: stored.claimIds }) };
    },

    /** Resumes an extraction that waited for an external agent (registered as `voice.extract`). */
    async continueExtraction(actor: Actor, sessionId: string) {
      const s = await loadSession(actor, sessionId);
      if (s.status !== 'finalized')
        throw new DomainError('conflict', 'This interview is not saved as evidence.');
      const state = extractionOf(s).state;
      if (state !== 'awaiting_agent' && state !== 'running')
        throw new DomainError('conflict', 'This interview is not waiting for fact extraction.');
      const stored = await performExtraction(s);
      const [fresh] = await db.select().from(voiceSessions).where(eq(voiceSessions.id, s.id));
      return {
        sessionId: s.id,
        extraction: extractionOf(fresh!),
        ...(stored && { claimIds: stored.claimIds }),
      };
    },

    /** The external-agent task behind an extraction was cancelled: record it, never leave it waiting. */
    async cancelExtraction(actor: Actor, sessionId: string) {
      const s = await loadSession(actor, sessionId);
      if (extractionOf(s).state !== 'awaiting_agent') return;
      await setExtraction(db, s.id, { state: 'failed', message: 'The external agent task was cancelled.' });
      await setSourceStatus(db, s.sourceId, 'committed');
    },

    /** A claim the candidate writes from a segment: stored as PROPOSED, attested, linked to that segment's span. */
    async createClaimFromSegment(actor: Actor, sessionId: string, input: z.input<typeof VoiceClaimInput>) {
      requireWriteOrScope(actor, 'evidence:write');
      const s = await loadSession(actor, sessionId);
      if (s.status !== 'finalized')
        throw new DomainError('conflict', 'Save the interview as evidence first.');
      const data = parse(VoiceClaimInput, input);
      const [seg] = await db
        .select()
        .from(voiceSegments)
        .where(and(eq(voiceSegments.id, data.segmentId), eq(voiceSegments.sessionId, s.id)));
      if (!seg?.spanId) throw new DomainError('not_found', 'Segment not found.');
      return db.transaction(async (tx) => {
        const r = await storeFacts(
          tx,
          s.workspaceId,
          s.candidateId,
          [
            {
              predicate: data.predicate,
              entityLabel: data.entityLabel,
              entityKey:
                entityKeyFor(data.predicate, data.entityLabel) || `manual:${slugKey(data.entityLabel)}`,
              valueText: data.valueText,
              spanIds: [seg.spanId as string],
              quote: seg.text,
              confidence: null,
            },
          ],
          { name: 'candidate', version: '1' },
        );
        if (r.claimIds.length === 0)
          throw new DomainError(
            'conflict',
            'You rejected an identical claim earlier, so it was not proposed again.',
          );
        await setSourceStatus(tx, s.sourceId, 'review');
        await audit(tx, actor, 'voice.claim_create', { type: 'evidence_claim', id: r.claimIds[0] });
        return { claimId: r.claimIds[0]!, created: r.created === 1 };
      });
    },

    // ───────────── worker side ─────────────

    /** Claims and executes at most one voice task (transcription or fact extraction). Null when nothing is ready. */
    async processOne(
      workerId: string,
      opts: { signal?: AbortSignal } = {},
    ): Promise<VoiceProcessOutcome | null> {
      const claimed = await queue.claim(workerId, { leaseMs, kinds: [TRANSCRIBE_TASK, EXTRACT_TASK] });
      if (!claimed) return null;
      const { task, exhausted } = claimed;
      if (exhausted) {
        const payload = TaskPayload.safeParse(task.payload);
        await db.transaction(async (tx) => {
          await queue.assertLease(tx, task.id, workerId);
          if (payload.success && payload.data.audioId)
            await tx
              .update(voiceAudio)
              .set({
                status: 'failed',
                error: 'Transcription was interrupted too many times.',
                updatedAt: now(),
              })
              .where(eq(voiceAudio.id, payload.data.audioId));
          else if (payload.success)
            await setExtraction(tx, payload.data.sessionId, {
              state: 'failed',
              message: 'Fact extraction was interrupted too many times.',
            });
          await queue.failTask(tx, task.id, 'Exhausted attempts.');
        });
        return { status: 'failed', kind: task.kind };
      }
      // Keep the lease alive during a long transcription; losing it aborts the work so it is never committed twice.
      const ctl = new AbortController();
      const onOuter = () => ctl.abort();
      opts.signal?.addEventListener('abort', onOuter, { once: true });
      const beat = setInterval(
        () => {
          queue
            .heartbeat(task.id, workerId, leaseMs)
            .then((ok) => {
              if (!ok) ctl.abort();
            })
            .catch(() => ctl.abort());
        },
        Math.max(1_000, Math.floor(leaseMs / 3)),
      );
      try {
        return task.kind === TRANSCRIBE_TASK
          ? await processTranscribe(task, workerId, ctl.signal)
          : await processExtract(task, workerId, ctl.signal);
      } catch (e) {
        if (e instanceof LeaseLostError) {
          // Shutdown: hand the task back untouched; otherwise someone else owns it now.
          if (opts.signal?.aborted) await queue.release(task.id, workerId);
          return { status: 'lease_lost', kind: task.kind };
        }
        throw e;
      } finally {
        clearInterval(beat);
        opts.signal?.removeEventListener('abort', onOuter);
      }
    },

    /** Number of voice tasks waiting (observability). */
    async queueDepth(): Promise<number> {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(tasks)
        .where(and(inArray(tasks.kind, [TRANSCRIBE_TASK, EXTRACT_TASK]), eq(tasks.state, 'queued')));
      return r?.n ?? 0;
    },
  };
}

export type VoiceService = ReturnType<typeof createVoiceService>;
