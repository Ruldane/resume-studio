/**
 * Candidate data portability and permanent deletion (SPEC §18.1 "Retention/deletion", acceptance A23).
 *
 * - Export: a JSON bundle (and optional ZIP with the stored files) containing ONLY the selected candidate's rows and
 *   the job postings their applications reference. No credentials, tokens, other candidates or other workspaces.
 * - Deletion: two steps. `requestDeletion` is a dry run that returns row counts and a single-use, 15-minute
 *   confirmation token (stored hashed in `deletion_jobs`). `deleteCandidate` additionally requires the exact display
 *   name, hard-deletes every candidate-owned row (FK cascade from `candidates`), plus rows that reference the
 *   candidate without a foreign key, then removes the stored files. It cannot be undone.
 *
 * Limits (also in docs/KNOWN_ISSUES.md): database backups and vendor-retained copies (model providers, MCP servers)
 * are outside this service; audit rows keep only ids/timestamps after their metadata is scrubbed.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  answerVersions,
  applicationInterviews,
  applicationNotes,
  applicationPackets,
  applicationSubmissions,
  applications,
  artifacts,
  auditEvents,
  candidateAnswers,
  candidateSelfProfiles,
  candidates,
  careerProfiles,
  claimSupports,
  committeePasses,
  companyResearch,
  conversations,
  type Db,
  deletionJobs,
  documents,
  documentVersions,
  evaluations,
  evidenceClaims,
  interviewSessions,
  interviewTurns,
  jobSnapshots,
  jobs,
  matches,
  mcpTokens,
  messages,
  modelTasks,
  profileDocuments,
  proofProjects,
  proposals,
  questions,
  radarSetJobs,
  radarSets,
  requirements,
  runEvents,
  runSteps,
  runs,
  skillBindings,
  sourceSnapshots,
  sourceSpans,
  sources,
  tasks,
  tremplinLinks,
  voiceAudio,
  voiceSegments,
  voiceSessions,
} from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { type ObjectStorage, storageKeys } from './storage';
import { createZip } from './zip';

/**
 * Every table that carries `candidate_id`. A test compares this list with the live schema so a new candidate-owned
 * table cannot be added without being exported and deleted.
 */
export const CANDIDATE_OWNED_TABLES = {
  career_profiles: careerProfiles,
  candidate_self_profiles: candidateSelfProfiles,
  sources,
  source_snapshots: sourceSnapshots,
  source_spans: sourceSpans,
  evidence_claims: evidenceClaims,
  claim_supports: claimSupports,
  candidate_answers: candidateAnswers,
  applications,
  matches,
  conversations,
  messages,
  documents,
  document_versions: documentVersions,
  proposals,
  artifacts,
  questions,
  answer_versions: answerVersions,
  application_packets: applicationPackets,
  application_submissions: applicationSubmissions,
  application_interviews: applicationInterviews,
  application_notes: applicationNotes,
  runs,
  run_steps: runSteps,
  run_events: runEvents,
  evaluations,
  radar_set_jobs: radarSetJobs,
  radar_sets: radarSets,
  interview_sessions: interviewSessions,
  interview_turns: interviewTurns,
  voice_sessions: voiceSessions,
  voice_audio: voiceAudio,
  voice_segments: voiceSegments,
  /** External-agent model tasks (prompts carry candidate data). Workspace-level tasks have a null candidate. */
  model_tasks: modelTasks,
  /** Wave 2: documents and context the candidate added, proof-of-work plans and hiring committee passes. */
  profile_documents: profileDocuments,
  proof_projects: proofProjects,
  committee_passes: committeePasses,
  /** Link to the candidate's own Tremplin account. Exported without the sealed token. */
  tremplin_links: tremplinLinks,
} as const;

type OwnedName = keyof typeof CANDIDATE_OWNED_TABLES;
type AnyTable = { candidateId: unknown };

const CONFIRMATION_TTL_MS = 15 * 60 * 1000;
export const EXPORT_SCHEMA_VERSION = 1;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const DeleteCandidateInput = z.object({
  confirmationToken: z.string().min(20).max(200),
  /** The candidate's exact display name, typed by the owner. */
  confirmName: z.string().min(1).max(200),
});

export interface PrivacyDeps {
  db: Db;
  storage: ObjectStorage;
  now?: () => Date;
}

export function createPrivacyService(deps: PrivacyDeps) {
  const { db, storage } = deps;
  const now = deps.now ?? (() => new Date());

  /** A signed-in user, or an MCP token that holds the explicit `privacy` scope. */
  function requireUser(actor: Actor) {
    if (actor.kind === 'mcp_token') return requireScope(actor, 'privacy');
    if (actor.kind !== 'user') throw new DomainError('forbidden', 'Only a signed-in user can do this.');
  }
  function requireOwner(actor: Actor) {
    requireUser(actor);
    if (actor.kind === 'mcp_token') return; // the scope is the owner's explicit grant (only owners can create tokens)
    if (actor.role !== 'owner') throw new DomainError('forbidden', 'Only a workspace owner can do this.');
  }

  async function rowsOf(name: OwnedName, candidateId: string) {
    const table = CANDIDATE_OWNED_TABLES[name] as unknown as AnyTable & Parameters<Db['select']>[0] & object;
    return (await db
      .select()
      .from(table as never)
      .where(eq((table as unknown as { candidateId: never }).candidateId, candidateId))) as Array<
      Record<string, unknown>
    >;
  }

  async function countsOf(candidateId: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const name of Object.keys(CANDIDATE_OWNED_TABLES) as OwnedName[]) {
      const table = CANDIDATE_OWNED_TABLES[name] as unknown as { candidateId: never };
      const rows = (await db
        .select({ n: sql<string>`count(*)` })
        .from(CANDIDATE_OWNED_TABLES[name] as never)
        .where(eq(table.candidateId, candidateId))) as unknown as Array<{ n: string }>;
      out[name] = Number(rows[0]?.n ?? 0);
    }
    return out;
  }

  async function storageKeysOf(candidateId: string): Promise<string[]> {
    const [a, b, c, d] = await Promise.all([
      db.select({ k: sources.storageKey }).from(sources).where(eq(sources.candidateId, candidateId)),
      db.select({ k: artifacts.storageKey }).from(artifacts).where(eq(artifacts.candidateId, candidateId)),
      db
        .select({ k: applicationPackets.storageKey })
        .from(applicationPackets)
        .where(eq(applicationPackets.candidateId, candidateId)),
      db.select({ k: voiceAudio.storageKey }).from(voiceAudio).where(eq(voiceAudio.candidateId, candidateId)),
    ]);
    return [...new Set([...a, ...b, ...c, ...d].map((r) => r.k).filter((k): k is string => !!k))];
  }

  async function referencedJobs(candidateId: string, workspaceId: string) {
    const apps = (await rowsOf('applications', candidateId)) as Array<{ jobId: string }>;
    const radar = (await rowsOf('radar_set_jobs', candidateId)) as Array<{ jobId: string }>;
    const jobIds = [...new Set([...apps, ...radar].map((a) => a.jobId))];
    if (jobIds.length === 0) return { jobIds, jobRows: [], snapshots: [], reqs: [], research: [] };
    const jobRows = await db
      .select()
      .from(jobs)
      .where(and(inArray(jobs.id, jobIds), eq(jobs.workspaceId, workspaceId)));
    const snapshots = await db.select().from(jobSnapshots).where(inArray(jobSnapshots.jobId, jobIds));
    const snapshotIds = snapshots.map((x) => x.id);
    const reqs =
      snapshotIds.length === 0
        ? []
        : await db.select().from(requirements).where(inArray(requirements.jobSnapshotId, snapshotIds));
    const research = await db.select().from(companyResearch).where(inArray(companyResearch.jobId, jobIds));
    return { jobIds, jobRows, snapshots, reqs, research };
  }

  async function buildBundle(actor: Actor, candidateId: string) {
    const candidate = await loadCandidate(db, actor, candidateId);
    const data: Record<string, unknown[]> = {};
    for (const name of Object.keys(CANDIDATE_OWNED_TABLES) as OwnedName[]) {
      data[name] = await rowsOf(name, candidateId);
    }
    // No credentials in an export: the sealed Tremplin token stays in the database.
    data.tremplin_links = (data.tremplin_links as Array<Record<string, unknown>>).map(
      ({ secretCiphertext: _c, secretKeyId: _k, ...rest }) => rest,
    );
    const j = await referencedJobs(candidateId, actor.workspaceId);
    const files: Array<{ key: string; entry: string }> = [];
    for (const s of data.sources as Array<{
      id: string;
      storageKey: string | null;
      originalFilename: string | null;
    }>) {
      if (s.storageKey)
        files.push({
          key: s.storageKey,
          entry: `files/sources/${s.id}-${safeName(s.originalFilename ?? 'source')}`,
        });
    }
    for (const a of data.artifacts as Array<{ id: string; storageKey: string; filename: string }>) {
      files.push({ key: a.storageKey, entry: `files/artifacts/${a.id}-${safeName(a.filename)}` });
    }
    for (const p of data.application_packets as Array<{ id: string; storageKey: string }>) {
      files.push({ key: p.storageKey, entry: `files/packets/${p.id}.zip` });
    }
    // Spoken interview audio: the transcript is in the tables; the recordings are exported as files.
    for (const a of data.voice_audio as Array<{ id: string; storageKey: string; mimeType: string }>) {
      files.push({ key: a.storageKey, entry: `files/voice/${a.id}.${a.mimeType.split('/')[1] ?? 'bin'}` });
    }
    const bundle = {
      schemaVersion: EXPORT_SCHEMA_VERSION,
      kind: 'resume-studio.candidate-export',
      exportedAt: now().toISOString(),
      note: 'Contains only this candidate and the job postings their applications reference. No credentials, tokens or other candidates.',
      candidate,
      tables: data,
      jobs: { jobs: j.jobRows, snapshots: j.snapshots, requirements: j.reqs, companyResearch: j.research },
      files: files.map((f) => f.entry),
    };
    return { candidate, bundle, files };
  }

  return {
    /** JSON bundle of one candidate's data. Original files are listed, not inlined (use `exportArchive`). */
    async exportBundle(actor: Actor, candidateId: string) {
      requireUser(actor);
      const { candidate, bundle } = await buildBundle(actor, candidateId);
      await audit(db, actor, 'candidate.export', { type: 'candidate', id: candidateId }, 'ok', {
        format: 'json',
      });
      return { filename: `candidate-${slug(candidate.displayName)}-export.json`, bundle };
    },

    /** ZIP with `data.json` plus the stored source files, artifacts and packets. Missing files are noted, not fatal. */
    async exportArchive(actor: Actor, candidateId: string) {
      requireUser(actor);
      const { candidate, bundle, files } = await buildBundle(actor, candidateId);
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      const missing: string[] = [];
      for (const f of files) {
        try {
          entries.push({ name: f.entry, data: await storage.get(f.key) });
        } catch {
          missing.push(f.entry);
        }
      }
      const json = JSON.stringify({ ...bundle, missingFiles: missing }, null, 2);
      entries.unshift({ name: 'data.json', data: new TextEncoder().encode(json) });
      await audit(db, actor, 'candidate.export', { type: 'candidate', id: candidateId }, 'ok', {
        format: 'zip',
        files: entries.length - 1,
      });
      return { filename: `candidate-${slug(candidate.displayName)}-export.zip`, bytes: createZip(entries) };
    },

    /**
     * Dry run. Returns what would be deleted and a single-use confirmation token (valid 15 minutes). Requesting again
     * invalidates the previous token. Nothing is changed.
     */
    async requestDeletion(actor: Actor, candidateId: string) {
      requireOwner(actor);
      const candidate = await loadCandidate(db, actor, candidateId);
      if (candidate.isDemo)
        throw new DomainError('forbidden', 'The synthetic demo candidates cannot be deleted.');
      const counts = await countsOf(candidateId);
      const files = (await storageKeysOf(candidateId)).length;
      const token = randomBytes(24).toString('base64url');
      const expiresAt = new Date(now().getTime() + CONFIRMATION_TTL_MS);
      await db.transaction(async (tx) => {
        await tx
          .update(deletionJobs)
          .set({ state: 'superseded', finishedAt: now() })
          .where(
            and(
              eq(deletionJobs.workspaceId, actor.workspaceId),
              eq(deletionJobs.targetId, candidateId),
              eq(deletionJobs.state, 'awaiting_confirmation'),
            ),
          );
        await tx.insert(deletionJobs).values({
          workspaceId: actor.workspaceId,
          targetType: 'candidate',
          targetId: candidateId,
          state: 'awaiting_confirmation',
          progress: { tokenHash: sha256(token), expiresAt: expiresAt.toISOString(), counts, files },
        });
        await audit(tx, actor, 'candidate.delete_requested', { type: 'candidate', id: candidateId });
      });
      return {
        confirmationToken: token,
        expiresAt: expiresAt.toISOString(),
        candidate: { id: candidate.id, displayName: candidate.displayName },
        willDelete: { rows: counts, storedFiles: files },
        irreversible: true as const,
      };
    },

    /** Permanently deletes the candidate. Requires the token from `requestDeletion` and the exact display name. */
    async deleteCandidate(actor: Actor, candidateId: string, input: z.input<typeof DeleteCandidateInput>) {
      requireOwner(actor);
      const data = DeleteCandidateInput.parse(input);
      const candidate = await loadCandidate(db, actor, candidateId);
      if (candidate.isDemo)
        throw new DomainError('forbidden', 'The synthetic demo candidates cannot be deleted.');
      if (data.confirmName !== candidate.displayName) {
        throw new DomainError('forbidden', 'The typed name does not match this candidate.');
      }
      const [job] = await db
        .select()
        .from(deletionJobs)
        .where(
          and(
            eq(deletionJobs.workspaceId, actor.workspaceId),
            eq(deletionJobs.targetId, candidateId),
            eq(deletionJobs.state, 'awaiting_confirmation'),
          ),
        );
      const p = (job?.progress ?? {}) as { tokenHash?: string; expiresAt?: string };
      if (!job || !p.tokenHash || !safeEqualHex(p.tokenHash, sha256(data.confirmationToken))) {
        throw new DomainError('forbidden', 'The confirmation token is not valid. Request deletion again.');
      }
      if (!p.expiresAt || new Date(p.expiresAt).getTime() < now().getTime()) {
        throw new DomainError('forbidden', 'The confirmation token has expired. Request deletion again.');
      }

      const keys = await storageKeysOf(candidateId);
      const counts = await countsOf(candidateId);
      const prefix = storageKeys.candidatePrefix(actor.workspaceId, candidateId);

      await db.transaction(async (tx) => {
        // Single use: claim the job first so a concurrent confirmation cannot run twice.
        const claimed = await tx
          .update(deletionJobs)
          .set({ state: 'running', progress: { counts, files: keys.length } })
          .where(and(eq(deletionJobs.id, job.id), eq(deletionJobs.state, 'awaiting_confirmation')))
          .returning({ id: deletionJobs.id });
        if (claimed.length === 0) throw new DomainError('conflict', 'This deletion is already in progress.');

        // Ids used to scrub audit metadata and to find rows that reference the candidate without a foreign key.
        const idSet = new Set<string>([candidateId]);
        for (const name of [
          'sources',
          'documents',
          'applications',
          'conversations',
          'runs',
          'questions',
          'evidence_claims',
          'career_profiles',
          'artifacts',
          'voice_sessions',
        ] as const) {
          const t = CANDIDATE_OWNED_TABLES[name] as unknown as { id: never; candidateId: never };
          const rows = (await tx
            .select({ id: t.id })
            .from(CANDIDATE_OWNED_TABLES[name] as never)
            .where(eq(t.candidateId, candidateId))) as Array<{ id: string }>;
          for (const r of rows) idSet.add(r.id);
        }
        const ids = [...idSet];

        const runIds = (
          await tx.select({ id: runs.id }).from(runs).where(eq(runs.candidateId, candidateId))
        ).map((r) => r.id);
        const jobIds = [
          ...new Set(
            (
              await tx
                .select({ jobId: applications.jobId })
                .from(applications)
                .where(eq(applications.candidateId, candidateId))
            ).map((r) => r.jobId),
          ),
        ];

        // Rows that reference the candidate without a foreign key.
        await tx
          .delete(skillBindings)
          .where(
            and(
              eq(skillBindings.workspaceId, actor.workspaceId),
              inArray(skillBindings.scopeType, ['candidate', 'profile', 'application']),
              inArray(skillBindings.scopeId, ids as never),
            ),
          );
        if (runIds.length > 0) {
          await tx
            .delete(tasks)
            .where(
              and(eq(tasks.workspaceId, actor.workspaceId), inArray(sql`${tasks.payload}->>'runId'`, runIds)),
            );
        }
        // Queued spoken-interview tasks (transcription / extraction) reference the candidate only in their payload.
        await tx
          .delete(tasks)
          .where(
            and(
              eq(tasks.workspaceId, actor.workspaceId),
              inArray(tasks.kind, ['voice.transcribe', 'voice.extract']),
              sql`${tasks.payload}->>'candidateId' = ${candidateId}`,
            ),
          );
        const tokens = await tx
          .select()
          .from(mcpTokens)
          .where(
            and(
              eq(mcpTokens.workspaceId, actor.workspaceId),
              sql`${candidateId}::uuid = any(${mcpTokens.candidateIds})`,
            ),
          );
        for (const t of tokens) {
          const left = t.candidateIds.filter((c) => c !== candidateId);
          await tx
            .update(mcpTokens)
            .set({ candidateIds: left, ...(left.length === 0 && !t.revokedAt && { revokedAt: now() }) })
            .where(eq(mcpTokens.id, t.id));
        }
        // Audit rows keep action, time and ids only: metadata may contain names or text.
        await tx
          .update(auditEvents)
          .set({ meta: { scrubbed: 'candidate-deleted' } })
          .where(
            and(
              eq(auditEvents.workspaceId, actor.workspaceId),
              or(
                inArray(auditEvents.targetId, ids),
                sql`${auditEvents.meta}::text like ${`%${candidateId}%`}`,
              ),
            ),
          );

        // The cascade removes every candidate-owned row (composite FKs on (candidate_id, workspace_id)).
        await tx
          .delete(candidates)
          .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, actor.workspaceId)));

        // Job postings that only this candidate's applications referenced.
        for (const jobId of jobIds) {
          const [still] = await tx
            .select({ id: applications.id })
            .from(applications)
            .where(eq(applications.jobId, jobId))
            .limit(1);
          const [inRadar] = await tx
            .select({ id: radarSetJobs.id })
            .from(radarSetJobs)
            .where(eq(radarSetJobs.jobId, jobId))
            .limit(1);
          if (!still && !inRadar)
            await tx.delete(jobs).where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, actor.workspaceId)));
        }
        await audit(tx, actor, 'candidate.delete', { type: 'candidate', id: candidateId }, 'ok', { counts });
      });

      // Stored files after the database commit; a failure is recorded and can be retried.
      let storageError: string | null = null;
      try {
        for (const k of keys) await storage.delete(k);
        await storage.deletePrefix(prefix);
      } catch (e) {
        storageError = e instanceof Error ? e.message.slice(0, 300) : 'storage cleanup failed';
      }
      await db
        .update(deletionJobs)
        .set({
          state: storageError ? 'storage_pending' : 'done',
          error: storageError,
          finishedAt: storageError ? null : now(),
          progress: { counts, files: keys.length, prefix, ...(storageError && { pendingKeys: keys }) },
        })
        .where(eq(deletionJobs.id, job.id));
      return {
        jobId: job.id,
        state: storageError ? ('storage_pending' as const) : ('done' as const),
        counts,
      };
    },

    /** Retries file removal for a deletion whose database part already committed. */
    async retryStorageCleanup(actor: Actor, jobId: string) {
      requireOwner(actor);
      if (!z.uuid().safeParse(jobId).success) throw new DomainError('not_found', 'Deletion job not found.');
      const [job] = await db
        .select()
        .from(deletionJobs)
        .where(and(eq(deletionJobs.id, jobId), eq(deletionJobs.workspaceId, actor.workspaceId)));
      if (!job) throw new DomainError('not_found', 'Deletion job not found.');
      if (job.state === 'done') return { state: 'done' as const };
      if (job.state !== 'storage_pending')
        throw new DomainError('conflict', 'This deletion has nothing to retry.');
      const prog = job.progress as { pendingKeys?: string[]; prefix?: string };
      for (const k of prog.pendingKeys ?? []) await storage.delete(k);
      if (prog.prefix) await storage.deletePrefix(prog.prefix);
      await db
        .update(deletionJobs)
        .set({ state: 'done', error: null, finishedAt: now() })
        .where(eq(deletionJobs.id, jobId));
      return { state: 'done' as const };
    },

    /** True when the actor may read the candidate (used by routes before streaming exports). */
    canAccess: (actor: Actor, candidateId: string) => candidateInScope(actor, candidateId),
  };
}

export type PrivacyService = ReturnType<typeof createPrivacyService>;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'candidate';
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'file';
